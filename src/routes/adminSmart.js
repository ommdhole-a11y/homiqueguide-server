// Admin: AI and WhatsApp usage, RERA checks, flagged members and editable settings. Mounted at /api/admin.
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { DEFAULTS, getConfig, setConfig } from "../lib/config.js";
import { PROVIDERS } from "../lib/ai/providers.js";
import { waReady, waSent, waLimits } from "../lib/whatsapp.js";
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

export default router;
