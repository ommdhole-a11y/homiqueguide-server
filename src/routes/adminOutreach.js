// Admin: the mail schedule. Mounted at /api/admin/outreach.
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit, rateLimit } from "../lib/security.js";
import { cleanString, normalizeEmail } from "../lib/validate.js";
import { emailAddressProblem } from "../lib/emailAddress.js";
import { sendEmail } from "../services/email.js";
import { DEFAULTS, FOOTER, MAILBOX_MAX, PER_DAY_MAX, addContacts, compose, gapMs, mailboxUse, saveSettings, settings, waitingFor } from "../lib/outreach.js";

const router = Router();
router.use(requireAuth);
const bad = (res, error, status = 400, fields) => res.status(status).json({ error, ...(fields ? { fields } : {}) });
const STATUSES = ["queued", "sending", "sent", "replied", "stopped", "bounced", "failed"];
const SAMPLE = { company: "ABC Homes", city: "Pune", kind: "builder" };

router.get("/", (_req, res) => {
  const s = settings();
  const now = Date.now();
  const rows = db.prepare("SELECT state, status, COUNT(*) n FROM outreach_contacts GROUP BY state, status").all();
  const names = [...new Set(rows.map((r) => r.state))];
  const place = (x) => (s.order.includes(x) ? s.order.indexOf(x) : 999);
  let ahead = 0;
  const states = names.sort((a, b) => place(a) - place(b) || a.localeCompare(b)).map((state) => {
    const by = Object.fromEntries(rows.filter((r) => r.state === state).map((r) => [r.status, r.n]));
    const paused = s.paused.includes(state);
    const waiting = by.queued || 0;
    const cities = db.prepare("SELECT city, COUNT(*) n FROM outreach_contacts WHERE state = ? GROUP BY city ORDER BY n DESC").all(state);
    const out = { state, paused, by, waiting, total: Object.values(by).reduce((a, b) => a + b, 0), cities, startsInDays: paused || !waiting ? null : Math.floor(ahead / s.perDay), endsInDays: null };
    if (!paused && waiting) { ahead += waiting; out.endsInDays = Math.floor((ahead - 1) / s.perDay); }
    return out;
  });
  const total = Object.fromEntries(STATUSES.map((k) => [k, rows.filter((r) => r.status === k).reduce((a, r) => a + r.n, 0)]));
  const today = db.prepare("SELECT COUNT(*) n FROM outreach_contacts WHERE sent_at > ?").get(new Date(now - 864e5).toISOString()).n;
  const { on, perDay, fromHour, toHour, subject, body, problem } = s;
  res.json({ data: { settings: { on, perDay, fromHour, toHour, subject, body, problem }, limits: { perDayMax: PER_DAY_MAX, mailbox: MAILBOX_MAX }, waitingFor: waitingFor(now, s), gapMinutes: Math.round(gapMs(s) / 60_000), today, mailboxToday: mailboxUse(now), total, states, footer: FOOTER, preview: { builder: compose(SAMPLE, s), broker: compose({ ...SAMPLE, company: "ABC Realty", kind: "broker" }, s) } } });
});

router.put("/settings", (req, res) => {
  const b = req.body || {};
  const old = settings();
  const next = {};
  const fields = {};
  const whole = (k, min, max, label) => { if (b[k] === undefined) return; const n = Number(b[k]); if (!Number.isInteger(n) || n < min || n > max) fields[k] = `${label} must be from ${min} to ${max}.`; else next[k] = n; };
  whole("perDay", 1, PER_DAY_MAX, "Mails a day");
  whole("fromHour", 6, 21, "Start");
  whole("toHour", 7, 22, "End");
  if (!fields.toHour && (next.toHour ?? old.toHour) <= (next.fromHour ?? old.fromHour)) fields.toHour = "The end must be after the start.";
  if (b.subject !== undefined) { next.subject = cleanString(b.subject, 150); if (next.subject.length < 5) fields.subject = "Write a subject."; }
  if (b.body !== undefined) { next.body = String(b.body).replace(/\r\n/g, "\n").trim().slice(0, 5000); if (next.body.length < 40) fields.body = "Write the mail."; }
  for (const k of ["subject", "body"]) { const odd = (next[k] || "").match(/\{(?!(company|city|things?)\})[^}]*\}/); if (odd) fields[k] = `${odd[0]} is not known. Use {company}, {city}, {thing} or {things}.`; }
  if (Array.isArray(b.order)) next.order = b.order.map((x) => cleanString(x, 60)).filter(Boolean).slice(0, 60);
  if (Array.isArray(b.paused)) next.paused = b.paused.map((x) => cleanString(x, 60)).filter(Boolean).slice(0, 60);
  if (typeof b.on === "boolean") { next.on = b.on; next.problem = ""; next.failures = 0; }
  if (Object.keys(fields).length) return bad(res, "Please fix the marked fields.", 400, fields);
  saveSettings(next);
  audit(req, "outreach.settings", { entity: "outreach", meta: { ...next, body: next.body ? "changed" : undefined } });
  res.json({ success: true });
});
router.post("/reset-text", (req, res) => { saveSettings({ subject: DEFAULTS.subject, body: DEFAULTS.body }); audit(req, "outreach.text_reset", { entity: "outreach" }); res.json({ success: true }); });

router.get("/contacts", (req, res) => {
  const where = ["1=1"], args = [];
  if (STATUSES.includes(req.query.status)) { where.push("status = ?"); args.push(req.query.status); }
  if (req.query.state) { where.push("state = ?"); args.push(cleanString(req.query.state, 60)); }
  if (["builder", "broker"].includes(req.query.kind)) { where.push("kind = ?"); args.push(req.query.kind); }
  const q = cleanString(req.query.q, 80);
  if (q) { where.push("(company LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR city LIKE ? ESCAPE '\\')"); args.push(...Array(3).fill(`%${q.replace(/[\\%_]/g, "\\$&")}%`)); }
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const sql = `FROM outreach_contacts WHERE ${where.join(" AND ")}`;
  res.json({ data: { page, total: db.prepare(`SELECT COUNT(*) n ${sql}`).get(...args).n, items: db.prepare(`SELECT * ${sql} ORDER BY COALESCE(sent_at, '') DESC, id LIMIT 50 OFFSET ?`).all(...args, (page - 1) * 50) } });
});

router.post("/contacts", (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!rows.length) return bad(res, "No companies were found.");
  if (rows.length > 3000) return bad(res, "Add up to 3,000 companies at a time.");
  const r = addContacts(rows);
  audit(req, "outreach.added", { entity: "outreach", meta: { added: r.added, already: r.already, wrong: r.wrong.length } });
  res.status(201).json({ data: { ...r, wrong: r.wrong.slice(0, 50), wrongCount: r.wrong.length } });
});

// Only a company that was not written to yet may go back into the line.
router.patch("/contacts/:id", (req, res) => {
  const c = db.prepare("SELECT * FROM outreach_contacts WHERE id = ?").get(req.params.id);
  if (!c) return bad(res, "Company not found.", 404);
  if (c.status === "sending") return bad(res, "This mail is going out right now.", 409);
  if (req.body?.status === "stopped") db.prepare("UPDATE outreach_contacts SET status = 'stopped', note = 'Stopped in the admin panel' WHERE id = ?").run(c.id);
  else if (req.body?.status === "queued" && c.status === "stopped" && !c.sent_at && c.note === "Stopped in the admin panel") db.prepare("UPDATE outreach_contacts SET status = 'queued', note = '' WHERE id = ?").run(c.id);
  else return bad(res, "This company cannot be put back in line.", 409);
  audit(req, "outreach.contact", { entity: "outreach", entityId: c.id, meta: { status: req.body.status } });
  res.json({ success: true });
});

router.post("/test", rateLimit({ name: "outreach-test", limit: 5, windowMs: 60 * 60_000 }), async (req, res) => {
  const to = normalizeEmail(req.body?.to);
  if (!to || emailAddressProblem(to)) return bad(res, "Enter a valid email address.", 400, { to: "Enter a valid email address." });
  try {
    const ok = await sendEmail({ to, ...compose({ ...SAMPLE, kind: req.body?.kind === "broker" ? "broker" : "builder" }), from: "HomiqueGuide <contact@homiqueguide.com>", logAs: "Free listing mail (test)" });
    return ok ? res.json({ success: true }) : bad(res, "This address cannot receive mail.");
  } catch (e) {
    console.error("Schedule test mail failed:", e.message);
    return bad(res, "The mail could not be sent. Nothing went out; try again.", 502);
  }
});

export default router;
