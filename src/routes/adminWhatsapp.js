// Admin: WhatsApp messages we start ourselves. Mounted at /api/admin/whatsapp.
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { cleanString, maskPhone, normalizePhone } from "../lib/validate.js";
import { getConfig, setConfig } from "../lib/config.js";
import { waReady } from "../lib/whatsapp.js";
import { TEMPLATES, templates, health, syncMeta, submitTemplates, createCustom, forCampaign, paidUse, readContacts, startCampaign, openedByHand, freeMode, freeUse, MAX_ROWS } from "../lib/waCampaign.js";

const router = Router();
router.use(requireAuth);
const meta = (fn) => async (req, res) => {
  if (!waReady() || !process.env.WA_WABA_ID) return res.status(503).json({ error: "WhatsApp is not set up on this server." });
  try {
    await fn(req, res);
  } catch (e) {
    res.status(502).json({ error: `WhatsApp said: ${e.message}` });
  }
};

router.get("/", (_req, res) => {
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  res.json({ data: {
    ready: waReady(), health: health(), settings: { mode: "free", ...getConfig("wa_auto") }, use: paidUse(), free: freeUse(),
    people: n("SELECT COUNT(*) n FROM wa_optin WHERE opted_out_at IS NULL"), stopped: n("SELECT COUNT(*) n FROM wa_optin WHERE opted_out_at IS NOT NULL"),
    waiting: n("SELECT COUNT(*) n FROM wa_outbox WHERE status = 'queued'"),
    kinds: db.prepare("SELECT kind, status, COUNT(*) n FROM wa_outbox WHERE created_at > ? GROUP BY kind, status").all(new Date(Date.now() - 30 * 864e5).toISOString()),
    templates: [...new Set([...Object.keys(TEMPLATES()), ...Object.keys(templates())])].map((name) => {
      const t = templates()[name];
      return { name, body: t?.body || TEMPLATES()[name]?.body || "", status: t?.status || "NOT_SENT", category: t?.category || "", reason: t?.reason || "", url: t?.url || "", campaign: forCampaign(t), custom: !TEMPLATES()[name] };
    }),
    campaigns: db.prepare("SELECT * FROM wa_campaigns ORDER BY created_at DESC LIMIT 50").all().map((c) => ({ id: c.id, name: c.name, template: c.template, createdAt: c.created_at, counts: Object.fromEntries(db.prepare("SELECT status, COUNT(*) n FROM wa_outbox WHERE campaign_id = ? GROUP BY status").all(c.id).map((r) => [r.status, r.n])) })),
    recent: db.prepare("SELECT id, kind, phone, template, status, error, created_at, sent_at FROM wa_outbox ORDER BY id DESC LIMIT 60").all().map((r) => ({ ...r, phone: maskPhone(r.phone) })),
  } });
});
router.put("/settings", (req, res) => {
  const bad = setConfig("wa_auto", req.body);
  if (bad) return res.status(400).json({ error: bad });
  audit(req, "whatsapp.settings", { entity: "config", entityId: "wa_auto", meta: req.body });
  res.json({ data: getConfig("wa_auto") });
});
router.post("/refresh", meta(async (_req, res) => {
  await syncMeta();
  res.json({ data: health() });
}));
router.post("/templates/setup", meta(async (req, res) => {
  const out = await submitTemplates();
  audit(req, "whatsapp.templates_sent", { entity: "whatsapp", meta: { sent: out.filter((x) => x.ok).length } });
  res.json({ data: out });
}));
router.post("/templates", meta(async (req, res) => {
  const r = await createCustom(req.body || {});
  if (r.error) return res.status(400).json(r);
  audit(req, "whatsapp.template_created", { entity: "whatsapp", entityId: r.name });
  res.status(201).json({ data: r });
}));

const rowsOf = (req) => (Array.isArray(req.body?.rows) ? req.body.rows : []);
const tooMany = (req, res) => rowsOf(req).length > MAX_ROWS && res.status(400).json({ error: `Upload up to ${MAX_ROWS.toLocaleString("en-IN")} numbers at a time.` });
router.post("/check", (req, res) => {
  if (tooMany(req, res)) return;
  const r = readContacts(rowsOf(req));
  res.json({ data: { good: r.good.length, sample: r.good.slice(0, 5), ...(freeMode() ? { list: r.good } : {}), bad: r.bad.slice(0, 20), badCount: r.bad.length, repeated: r.repeated, stopped: r.stopped } });
});
// Free: staff send from their own WhatsApp; we note who was opened.
router.post("/by-hand", (req, res) => {
  const note = cleanString(req.body?.consentNote, 200);
  const phone = normalizePhone(cleanString(req.body?.phone, 30));
  if (req.body?.consent !== true || note.length < 5) return res.status(400).json({ error: "Confirm that these people agreed, and write where they agreed." });
  if (!readContacts([{ phone }]).good.length) return res.status(400).json({ error: "This number is not valid, or the person said STOP." });
  openedByHand({ phone, name: cleanString(req.body?.name, 80), note });
  res.status(201).json({ data: { ok: true } });
});
router.post("/campaigns", (req, res) => {
  if (tooMany(req, res)) return;
  const name = cleanString(req.body?.name, 80);
  const note = cleanString(req.body?.consentNote, 200);
  const template = String(req.body?.template || "");
  if (freeMode()) return res.status(400).json({ error: "Free mode is on. Bulk sending by the system is paid, so send these from your own WhatsApp." });
  if (name.length < 3) return res.status(400).json({ error: "Give this campaign a name." });
  if (!forCampaign(templates()[template])) return res.status(400).json({ error: "Choose a message that Meta has approved." });
  if (req.body?.consent !== true || note.length < 5) return res.status(400).json({ error: "Confirm that these people agreed, and write where they agreed." });
  const r = startCampaign({ name, template, rows: rowsOf(req), note, by: req.user?.id || req.user?.sub || null });
  if (r.error) return res.status(400).json({ error: r.error });
  audit(req, "whatsapp.campaign_started", { entity: "whatsapp", entityId: r.id, meta: { queued: r.queued, note } });
  res.status(201).json({ data: { id: r.id, queued: r.queued } });
});
router.post("/campaigns/:id/stop", (req, res) => {
  const r = db.prepare("UPDATE wa_outbox SET status = 'cancelled', error = 'Stopped by staff' WHERE campaign_id = ? AND status = 'queued'").run(req.params.id);
  audit(req, "whatsapp.campaign_stopped", { entity: "whatsapp", entityId: req.params.id, meta: { cancelled: r.changes } });
  res.json({ data: { cancelled: r.changes } });
});

export default router;
