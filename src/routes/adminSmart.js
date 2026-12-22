// Admin: AI and WhatsApp usage, RERA checks, packages and payments, flagged
// members and editable settings. Mounted at /api/admin.
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { notify } from "../lib/notify.js";
import { DEFAULTS, getConfig, setConfig } from "../lib/config.js";
import { PROVIDERS } from "../lib/ai/providers.js";
import { waReady, waSent, waLimits } from "../lib/whatsapp.js";
import { mapPlan, activate } from "../lib/plans.js";
import { rebuildAll } from "../lib/jobs.js";

const router = Router();
router.use(requireAuth);
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

router.get("/usage", (_req, res) => {
  res.json({
    data: {
      providers: Object.keys(PROVIDERS).map((name) => ({ name, ready: Boolean(PROVIDERS[name]()), ...db.prepare("SELECT IFNULL(SUM(calls),0) calls, IFNULL(SUM(failures),0) failures, IFNULL(SUM(tokens),0) tokens FROM ai_usage WHERE provider = ? AND day = date('now')").get(name) })),
      cacheHits: db.prepare("SELECT IFNULL(SUM(calls),0) n FROM ai_usage WHERE provider = 'cache' AND day = date('now')").get().n,
      days: db.prepare("SELECT day, SUM(calls) calls, SUM(failures) failures FROM ai_usage WHERE provider <> 'cache' AND day > date('now','-14 days') GROUP BY day ORDER BY day DESC").all(),
      whatsapp: { ready: waReady(), sent: waSent(), limit: waLimits().limit, slowsAt: waLimits().soft },
      jobs: db.prepare("SELECT key, value, updated_at FROM app_config WHERE key LIKE 'job:%'").all(),
    },
  });
});

router.get("/config/:key", (req, res) => (req.params.key in DEFAULTS ? res.json({ data: getConfig(req.params.key) }) : res.status(404).json({ error: "Unknown setting." })));
router.put("/config/:key", (req, res) => {
  const bad = setConfig(req.params.key, req.body?.value);
  if (bad) return res.status(400).json({ error: bad });
  audit(req, "config.updated", { entity: "config", entityId: req.params.key });
  if (req.params.key === "trust_weights") rebuildAll();
  res.json({ data: getConfig(req.params.key) });
});

// MahaRERA's site refuses automated requests (checked 22 Dec 2026), so staff
// look the number up on the official site and record what it says.
router.get("/rera", (_req, res) => {
  const rows = db.prepare("SELECT id, title, slug, city, builder_name, rera_number, rera_check, rera_checked_at, rera_completion, project_status FROM properties WHERE rera_number <> '' AND deleted_at IS NULL AND region = 'India' ORDER BY rera_check <> '' , rera_checked_at LIMIT 300").all();
  res.json({ data: rows, portal: "https://maharera.maharashtra.gov.in/" });
});
router.post("/rera/:id", (req, res) => {
  const status = ["verified", "not_found", "mismatch"].includes(req.body?.status) ? req.body.status : null;
  const completion = clip(req.body?.completion, 7);
  if (!status) return res.status(400).json({ error: "Choose a result." });
  if (completion && !/^20\d\d-(0[1-9]|1[0-2])$/.test(completion)) return res.status(400).json({ error: "Completion date must be a month and year." });
  const r = db.prepare("UPDATE properties SET rera_check = ?, rera_completion = ?, rera_checked_at = datetime('now') WHERE id = ? AND rera_number <> ''").run(status, completion, req.params.id);
  if (!r.changes) return res.status(404).json({ error: "Listing not found." });
  audit(req, `rera.${status}`, { entity: "property", entityId: req.params.id, meta: { completion } });
  res.json({ success: true });
});

router.get("/flagged-users", (_req, res) => {
  const users = db.prepare("SELECT id, name, email, status, needs_review FROM users WHERE needs_review <> '' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200").all();
  res.json({ data: users.map((u) => ({ ...u, messages: db.prepare("SELECT body, flags, created_at FROM chat_messages WHERE sender_id = ? AND flags <> '[]' ORDER BY id DESC LIMIT 5").all(u.id) })) });
});
router.post("/flagged-users/:id/clear", (req, res) => {
  db.prepare("UPDATE users SET needs_review = '' WHERE id = ?").run(req.params.id);
  // Old messages no longer count towards a new flag.
  db.prepare("UPDATE chat_messages SET flags = '[]' WHERE sender_id = ?").run(req.params.id);
  audit(req, "user.flag_cleared", { entity: "user", entityId: req.params.id });
  res.json({ success: true });
});

// ------------------------------------------------ packages

router.get("/plans", (_req, res) => res.json({ data: db.prepare("SELECT * FROM plans ORDER BY sort_order").all().map(mapPlan) }));
const FLAGS = ["ai_lead_score", "crm_export", "project_qa"];
router.put("/plans/:code", (req, res) => {
  const b = req.body || {};
  const code = req.params.code;
  if (!/^[a-z0-9_]{3,40}$/.test(code)) return res.status(400).json({ error: "Code: small letters, numbers and _ only." });
  const price = b.price === null || b.price === "" || b.price === undefined ? null : Number(b.price);
  const days = Number(b.durationDays);
  const name = clip(b.name, 60);
  if (!name || !["owner", "agent", "developer"].includes(b.audience)) return res.status(400).json({ error: "Enter a name and who it is for (owner, agent or developer)." });
  if (price !== null && !(price >= 0 && price <= 1e7)) return res.status(400).json({ error: "Enter a valid price, or leave it empty for “Contact us”." });
  if (!Number.isInteger(days) || days < 1 || days > 730) return res.status(400).json({ error: "Duration must be 1 to 730 days." });
  const int = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
  const e = { featured_count: int(b.entitlements?.featured_count, 500), ...(int(b.entitlements?.target_visits, 500) ? { target_visits: int(b.entitlements.target_visits, 500) } : {}), ...Object.fromEntries(FLAGS.filter((k) => b.entitlements?.[k]).map((k) => [k, true])) };
  const features = (Array.isArray(b.features) ? b.features : []).map((x) => clip(x, 120)).filter(Boolean).slice(0, 12);
  db.prepare(
    `INSERT INTO plans (code, audience, name, description, price, duration_days, features, entitlements, refund_policy, active, sort_order) VALUES (@code, @audience, @name, @description, @price, @days, @features, @e, @refund, @active, @sort)
     ON CONFLICT(code) DO UPDATE SET audience=@audience, name=@name, description=@description, price=@price, duration_days=@days, features=@features, entitlements=@e, refund_policy=@refund, active=@active, sort_order=@sort`
  ).run({ code, audience: b.audience, name, description: clip(b.description, 300), price, days, features: JSON.stringify(features), e: JSON.stringify(e), refund: clip(b.refundPolicy, 1000), active: b.active === false ? 0 : 1, sort: int(b.sortOrder, 999) });
  audit(req, "plan.saved", { entity: "plan", entityId: code, meta: { price } });
  res.json({ data: mapPlan(db.prepare("SELECT * FROM plans WHERE code = ?").get(code)) });
});

router.get("/subscriptions", (_req, res) => {
  res.json({ data: db.prepare("SELECT s.*, p.name AS plan, u.name AS user_name, u.email AS user_email FROM subscriptions s JOIN plans p ON p.code = s.plan_code JOIN users u ON u.id = s.user_id ORDER BY s.status = 'pending' DESC, s.status = 'refund_due' DESC, s.created_at DESC LIMIT 300").all() });
});
router.post("/subscriptions/:id", (req, res) => {
  const s = db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(req.params.id);
  const action = req.body?.action;
  const note = clip(req.body?.note, 300);
  if (!s) return res.status(404).json({ error: "Payment not found." });
  if (action === "approve" && s.status === "pending") activate(s, db.prepare("SELECT * FROM plans WHERE code = ?").get(s.plan_code));
  else if (action === "reject" && s.status === "pending") {
    if (note.length < 5) return res.status(400).json({ error: "Write a reason." });
    db.prepare("UPDATE subscriptions SET status = 'rejected', note = ? WHERE id = ?").run(note, s.id);
    notify(s.user_id, "package", "Payment could not be confirmed", note, "/packages");
  } else if (action === "refunded" && s.status === "refund_due") {
    // Staff send the money from the bank; this only records it.
    db.prepare("UPDATE subscriptions SET status = 'refunded', note = ? WHERE id = ?").run(note || s.note, s.id);
    notify(s.user_id, "package", "Refund sent", note, "/packages");
  } else return res.status(409).json({ error: "This action does not fit the current status." });
  audit(req, `package.${action}`, { entity: "subscription", entityId: s.id, meta: { note } });
  res.json({ success: true });
});

export default router;
