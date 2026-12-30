// Admin: company mail, who may read which address, the list of mails the site
// sent, and storage figures. Mounted at /api/admin. People with the role
// "mail_staff" reach only the addresses given to them here.
import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mailBoxesOf, requireAuth, requirePanel, setupLink } from "../middleware/auth.js";
import { audit, rateLimit } from "../lib/security.js";
import { cleanString, normalizeEmail } from "../lib/validate.js";
import { BOXES, BOX_KEYS, addressOf, mailboxReady, readAttachment, sendFrom, syncMail, syncState, unreadIn } from "../lib/mailbox.js";
import { emailAddressProblem } from "../lib/emailAddress.js";
import { storageUsage } from "../lib/storageUsage.js";
import { emailIsDevMode, sendStaffInvite } from "../services/email.js";

const router = Router();
const bad = (res, error, status = 400, fields) => res.status(status).json({ error, ...(fields ? { fields } : {}) });
const marks = (a) => a.map(() => "?").join(",");
const now = () => new Date().toISOString();

const access = (req, _res, next) => { req.boxes = mailBoxesOf(req.user); next(); };
const mail = [requirePanel, access];

const brief = (m) => ({ id: m.id, box: m.box, direction: m.direction, fromName: m.from_name, fromEmail: m.from_email, to: m.to_text, subject: m.subject, preview: m.preview, read: Boolean(m.read_at), done: Boolean(m.done_at), files: JSON.parse(m.attachments).filter((a) => !a.inline).length, at: m.created_at });
const full = (m) => ({ ...brief(m), text: m.body_text, html: m.body_html, hiddenImages: m.hidden_images, sentAs: m.sent_as, attachments: JSON.parse(m.attachments).map((a, index) => ({ ...a, index })).filter((a) => !a.inline) });
const one = (req) => (req.boxes.read.length ? db.prepare(`SELECT * FROM mail_messages WHERE id = ? AND box IN (${marks(req.boxes.read)})`).get(req.params.id, ...req.boxes.read) : null);

router.get("/mail", mail, (req, res) => {
  const mine = req.boxes.read;
  const box = BOX_KEYS.includes(req.query.box) ? req.query.box : "";
  if (box && !mine.includes(box)) return bad(res, "You do not have access to this address.", 403);
  const view = ["inbox", "unread", "done", "sent"].includes(req.query.view) ? req.query.view : "inbox";
  const boxes = box ? [box] : mine;
  const s = syncState();
  const meta = { boxes: BOXES.filter((b) => mine.includes(b.key)).map((b) => ({ ...b, address: addressOf(b.key), unread: unreadIn([b.key]), canReply: req.boxes.reply.includes(b.key) })), sync: { ready: mailboxReady(), at: s.at || null, error: s.error || "" } };
  if (!boxes.length) return res.json({ data: { ...meta, items: [], total: 0 } });
  const where = [`box IN (${marks(boxes)})`, { inbox: "direction = 'in' AND done_at IS NULL", unread: "direction = 'in' AND done_at IS NULL AND read_at IS NULL", done: "direction = 'in' AND done_at IS NOT NULL", sent: "direction = 'out'" }[view]];
  const args = [...boxes];
  const q = cleanString(req.query.q, 80);
  if (q) {
    where.push("(subject LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\' OR from_email LIKE ? ESCAPE '\\' OR to_text LIKE ? ESCAPE '\\' OR body_text LIKE ? ESCAPE '\\')");
    args.push(...Array(5).fill(`%${q.replace(/[\\%_]/g, "\\$&")}%`));
  }
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const sql = `FROM mail_messages WHERE ${where.join(" AND ")}`;
  res.json({ data: { ...meta, page, total: db.prepare(`SELECT COUNT(*) n ${sql}`).get(...args).n, items: db.prepare(`SELECT *, substr(body_text, 1, 160) preview ${sql} ORDER BY created_at DESC LIMIT 30 OFFSET ?`).all(...args, (page - 1) * 30).map(brief) } });
});

router.post("/mail/check", mail, rateLimit({ name: "mail-check", limit: 20, windowMs: 10 * 60_000 }), async (_req, res) => {
  if (!mailboxReady()) return bad(res, "The mailbox login is not set on this server.", 409);
  const r = await syncMail();
  return r.error ? bad(res, r.error, 502) : res.json({ data: { added: r.added } });
});

router.get("/mail/unread", mail, (req, res) => res.json({ data: { unread: unreadIn(req.boxes.read) } }));

router.get("/mail/m/:id", mail, (req, res) => {
  const m = one(req);
  if (!m) return bad(res, "Mail not found.", 404);
  if (!m.read_at) db.prepare("UPDATE mail_messages SET read_at = ? WHERE id = ?").run(now(), m.id);
  const thread = db.prepare(`SELECT * FROM mail_messages WHERE thread = ? AND box IN (${marks(req.boxes.read)}) ORDER BY created_at LIMIT 100`).all(m.thread, ...req.boxes.read);
  res.json({ data: { ...full({ ...m, read_at: now() }), canReply: req.boxes.reply.includes(m.box), thread: thread.map(full) } });
});

router.patch("/mail/m/:id", mail, (req, res) => {
  const m = one(req);
  if (!m) return bad(res, "Mail not found.", 404);
  const b = req.body || {};
  if (typeof b.read === "boolean") db.prepare("UPDATE mail_messages SET read_at = ? WHERE id = ?").run(b.read ? m.read_at || now() : null, m.id);
  if (typeof b.done === "boolean") db.prepare("UPDATE mail_messages SET done_at = ? WHERE id = ?").run(b.done ? now() : null, m.id);
  if (b.box !== undefined) {
    if (!req.boxes.read.includes(b.box)) return bad(res, "You do not have access to this address.", 403);
    db.prepare("UPDATE mail_messages SET box = ? WHERE id = ?").run(b.box, m.id);
    audit(req, "mail.moved", { entity: "mail", entityId: m.id, meta: { from: m.box, to: b.box } });
  }
  res.json({ success: true });
});

router.get("/mail/m/:id/files/:index", mail, async (req, res) => {
  const m = one(req);
  if (!m || m.direction !== "in" || !/^\d{1,3}$/.test(req.params.index)) return bad(res, "File not found.", 404);
  try {
    const f = await readAttachment(m, Number(req.params.index));
    if (!f) return bad(res, "This file is no longer in the mailbox.", 404);
    // Always saved, never opened by the browser on our own address.
    res.set({ "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cache-Control": "no-store" });
    res.attachment(String(f.filename || "file").replace(/[\r\n"\\/]/g, "_")).type("application/octet-stream").send(f.content);
  } catch (e) {
    console.error("Mail file failed:", e.message);
    bad(res, "The mailbox did not answer. Try again.", 502);
  }
});

router.post("/mail/send", mail, rateLimit({ name: "mail-send", limit: 60, windowMs: 60 * 60_000 }), async (req, res) => {
  const b = req.body || {};
  const reply = b.replyTo ? one({ boxes: req.boxes, params: { id: String(b.replyTo) } }) : null;
  if (b.replyTo && !reply) return bad(res, "Mail not found.", 404);
  const box = reply ? reply.box : b.box;
  if (!req.boxes.reply.includes(box)) return bad(res, "You may read this address but not send from it.", 403);
  // An answer goes to the person who wrote, not to an address from the browser.
  const to = reply ? normalizeEmail(reply.direction === "in" ? reply.from_email : reply.to_text) : normalizeEmail(b.to);
  const subject = reply ? (/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`) : cleanString(b.subject, 200);
  const text = String(b.text || "").replace(/\r\n/g, "\n").trim().slice(0, 20_000);
  const fields = {};
  if (!to) fields.to = "Enter a valid email address.";
  else if (emailAddressProblem(to)) fields.to = emailAddressProblem(to);
  if (!subject) fields.subject = "Enter a subject.";
  if (text.length < 2) fields.text = "Write your message.";
  if (Object.keys(fields).length) return bad(res, "Please fix the marked fields.", 400, fields);
  try {
    const sent = await sendFrom({ box, to, subject, text, reply, user: req.user });
    if (!sent) return bad(res, "This address cannot receive mail. Check the spelling.", 400, { to: "This address cannot receive mail." });
    audit(req, "mail.sent", { entity: "mail", entityId: sent.id, meta: { box, to, reply: Boolean(reply) } });
    res.status(201).json({ data: sent });
  } catch (e) {
    console.error("Mail not sent:", e.message);
    bad(res, "The mail could not be sent. Nothing went out; try again.", 502);
  }
});

// ------------------------------------------------ mails the site sent by itself

router.get("/mail/log", requireAuth, (req, res) => {
  const q = `%${cleanString(req.query.q, 80).replace(/[\\%_]/g, "\\$&")}%`;
  res.json({ data: { items: db.prepare("SELECT * FROM mail_log WHERE to_email LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 200").all(q, q), week: db.prepare("SELECT status, COUNT(*) n FROM mail_log WHERE created_at >= datetime('now','-7 days') GROUP BY status").all() } });
});

// ------------------------------------------------ people who may read mail

const person = (u) => ({ id: u.id, name: u.name, email: u.email, active: u.status === "active", ready: Boolean(u.password_hash), lastLogin: u.last_login_at, ...mailBoxesOf(u) });
const getPerson = (id) => db.prepare("SELECT * FROM users WHERE id = ? AND role = 'mail_staff' AND deleted_at IS NULL").get(id);
function setBoxes(id, b) {
  const read = BOX_KEYS.filter((k) => [].concat(b.read || []).includes(k));
  db.prepare("DELETE FROM mail_access WHERE user_id = ?").run(id);
  for (const k of read) db.prepare("INSERT INTO mail_access (user_id, box, can_reply) VALUES (?, ?, ?)").run(id, k, [].concat(b.reply || []).includes(k) ? 1 : 0);
}
async function invite(u) {
  const link = setupLink(u);
  const sent = await sendStaffInvite(u.email, u.name, link).catch((e) => { console.error("Invite failed:", e.message); return false; });
  return { sent, ...(emailIsDevMode() ? { devLink: link } : {}) };
}

router.get("/mail/staff", requireAuth, (_req, res) => res.json({ data: { boxes: BOXES.map((b) => ({ ...b, address: addressOf(b.key) })), people: db.prepare("SELECT * FROM users WHERE role = 'mail_staff' AND deleted_at IS NULL ORDER BY name COLLATE NOCASE").all().map(person) } }));
router.post("/mail/staff", requireAuth, async (req, res) => {
  const b = req.body || {};
  const name = cleanString(b.name, 80);
  const email = normalizeEmail(b.email);
  const fields = {};
  if (name.length < 2) fields.name = "Enter the name.";
  if (!email || emailAddressProblem(email)) fields.email = "Enter a valid email address.";
  if (!BOX_KEYS.some((k) => [].concat(b.read || []).includes(k))) fields.read = "Choose at least one address.";
  if (Object.keys(fields).length) return bad(res, "Please fix the marked fields.", 400, fields);
  if (db.prepare("SELECT 1 FROM users WHERE email = ? COLLATE NOCASE").get(email)) return bad(res, "This email already has a HomiqueGuide account. Use another email for mail access.", 409, { email: "Already in use." });
  const id = nanoid();
  db.transaction(() => {
    db.prepare("INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?, ?, ?, '', 'mail_staff', 'active')").run(id, name, email);
    setBoxes(id, b);
  })();
  audit(req, "mail_staff.added", { entity: "user", entityId: id, meta: { read: b.read, reply: b.reply } });
  const u = getPerson(id);
  res.status(201).json({ data: { ...person(u), invite: await invite(u) } });
});
router.put("/mail/staff/:id", requireAuth, (req, res) => {
  const u = getPerson(req.params.id);
  if (!u) return bad(res, "Person not found.", 404);
  const b = req.body || {};
  db.transaction(() => {
    if (typeof b.active === "boolean") db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(b.active ? "active" : "suspended", u.id);
    if (b.read) setBoxes(u.id, b);
  })();
  audit(req, "mail_staff.changed", { entity: "user", entityId: u.id, meta: { active: b.active, read: b.read, reply: b.reply } });
  res.json({ data: person(getPerson(u.id)) });
});
router.post("/mail/staff/:id/invite", requireAuth, async (req, res) => {
  const u = getPerson(req.params.id);
  if (!u || u.status !== "active") return bad(res, "Turn this person's access on first.", 409);
  audit(req, "mail_staff.invited", { entity: "user", entityId: u.id });
  const r = await invite(u);
  return r.sent ? res.json({ data: r }) : bad(res, "The email could not be sent.", 502);
});

// ------------------------------------------------ storage

router.get("/storage", requireAuth, async (req, res) => res.json({ data: await storageUsage(req.query.fresh === "1") }));

export default router;
