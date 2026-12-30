// Admin: company mail, who may read which address, the list of mails the site
// sent, and storage figures. Mounted at /api/admin.
// Employees reach only the addresses given to them (adminStaff.js).
import { Router } from "express";
import db from "../db.js";
import { mailBoxesOf, requireAuth, requirePanel } from "../middleware/auth.js";
import { audit, rateLimit } from "../lib/security.js";
import { cleanString, normalizeEmail } from "../lib/validate.js";
import { BOXES, BOX_KEYS, addressOf, mailboxReady, readAttachment, sendFrom, syncMail, syncState, unreadIn } from "../lib/mailbox.js";
import { emailAddressProblem } from "../lib/emailAddress.js";
import { storageUsage } from "../lib/storageUsage.js";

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

// ------------------------------------------------ storage

router.get("/storage", requireAuth, async (req, res) => res.json({ data: await storageUsage(req.query.fresh === "1") }));

export default router;
