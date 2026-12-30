// Employees: a login of their own, with only the sections and company mail
// addresses ticked here. Admins only (this path is in no section).
import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mailBoxesOf, requireAuth, setupLink } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { cleanString, normalizeEmail } from "../lib/validate.js";
import { emailAddressProblem } from "../lib/emailAddress.js";
import { BOXES, BOX_KEYS, addressOf } from "../lib/mailbox.js";
import { LEVELS, SECTIONS, SECTION_KEYS, accessOf } from "../lib/staff.js";
import { emailIsDevMode, sendStaffInvite } from "../services/email.js";

const router = Router();
router.use(requireAuth);
const bad = (res, error, status = 400, fields) => res.status(status).json({ error, ...(fields ? { fields } : {}) });

const SELECT = "SELECT u.*, s.code, s.title, s.contact FROM users u JOIN staff_profiles s ON s.user_id = u.id WHERE u.role = 'staff' AND u.deleted_at IS NULL";
const one = (id) => db.prepare(`${SELECT} AND u.id = ?`).get(id);
const map = (u) => ({ id: u.id, code: u.code, name: u.name, email: u.email, title: u.title, contact: u.contact, active: u.status === "active", ready: Boolean(u.password_hash), lastLogin: u.last_login_at, createdAt: u.created_at, access: accessOf(u.id), mail: mailBoxesOf(u) });

function readForm(b, isNew) {
  const v = { name: cleanString(b.name, 80), title: cleanString(b.title, 60), contact: cleanString(b.contact, 20), email: normalizeEmail(b.email), access: {}, read: [], reply: [] };
  for (const k of SECTION_KEYS) if (LEVELS.includes(b.access?.[k])) v.access[k] = b.access[k];
  v.read = BOX_KEYS.filter((k) => [].concat(b.mail?.read || []).includes(k));
  v.reply = v.read.filter((k) => [].concat(b.mail?.reply || []).includes(k));
  const fields = {};
  if (v.name.length < 2) fields.name = "Enter the name.";
  if (v.contact && !/^[+\d][\d\s-]{7,18}$/.test(v.contact)) fields.contact = "Enter a valid phone number, or leave it empty.";
  if (isNew && (!v.email || emailAddressProblem(v.email))) fields.email = "Enter a valid email address.";
  if (!Object.keys(v.access).length && !v.read.length) fields.access = "Tick at least one section.";
  return { v, fields };
}
function saveAccess(id, v) {
  db.prepare("DELETE FROM staff_access WHERE user_id = ?").run(id);
  for (const [k, level] of Object.entries(v.access)) db.prepare("INSERT INTO staff_access (user_id, section, level) VALUES (?, ?, ?)").run(id, k, level);
  db.prepare("DELETE FROM mail_access WHERE user_id = ?").run(id);
  for (const k of v.read) db.prepare("INSERT INTO mail_access (user_id, box, can_reply) VALUES (?, ?, ?)").run(id, k, v.reply.includes(k) ? 1 : 0);
}
async function invite(u) {
  const link = setupLink(u);
  const sent = await sendStaffInvite(u.email, u.name, u.code, link).catch((e) => { console.error("Invite failed:", e.message); return false; });
  return { sent: Boolean(sent), ...(emailIsDevMode() ? { devLink: link } : {}) };
}

router.get("/", (_req, res) => res.json({ data: {
  sections: SECTIONS.map(({ key, label, group }) => ({ key, label, group })),
  boxes: BOXES.map((b) => ({ key: b.key, address: addressOf(b.key) })),
  people: db.prepare(`${SELECT} ORDER BY s.number`).all().map(map),
} }));

router.post("/", async (req, res) => {
  const { v, fields } = readForm(req.body || {}, true);
  if (Object.keys(fields).length) return bad(res, "Please fix the marked fields.", 400, fields);
  if (db.prepare("SELECT 1 FROM users WHERE email = ? COLLATE NOCASE").get(v.email)) return bad(res, "This email already has a HomiqueGuide account. Use another email for the employee.", 409, { email: "Already in use." });
  const id = nanoid();
  db.transaction(() => {
    const number = (db.prepare("SELECT MAX(number) n FROM staff_profiles").get().n || 100) + 1;
    db.prepare("INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?, ?, ?, '', 'staff', 'active')").run(id, v.name, v.email);
    db.prepare("INSERT INTO staff_profiles (user_id, number, code, title, contact) VALUES (?, ?, ?, ?, ?)").run(id, number, `HQ${number}`, v.title, v.contact);
    saveAccess(id, v);
  })();
  audit(req, "employee.added", { entity: "user", entityId: id, meta: { access: v.access, mail: v.read } });
  const u = one(id);
  res.status(201).json({ data: { ...map(u), invite: await invite(u) } });
});

router.put("/:id", (req, res) => {
  const u = one(req.params.id);
  if (!u) return bad(res, "Employee not found.", 404);
  const { v, fields } = readForm(req.body || {}, false);
  if (Object.keys(fields).length) return bad(res, "Please fix the marked fields.", 400, fields);
  db.transaction(() => {
    db.prepare("UPDATE users SET name = ?, updated_at = datetime('now') WHERE id = ?").run(v.name, u.id);
    db.prepare("UPDATE staff_profiles SET title = ?, contact = ? WHERE user_id = ?").run(v.title, v.contact, u.id);
    saveAccess(u.id, v);
  })();
  audit(req, "employee.access_changed", { entity: "user", entityId: u.id, meta: { access: v.access, mail: v.read } });
  res.json({ data: map(one(u.id)) });
});

// Off: refused from the next click on, whatever is still open on their screen.
router.post("/:id/active", (req, res) => {
  const u = one(req.params.id);
  if (!u) return bad(res, "Employee not found.", 404);
  if (typeof req.body?.active !== "boolean") return bad(res, "Choose on or off.");
  db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(req.body.active ? "active" : "suspended", u.id);
  audit(req, req.body.active ? "employee.login_on" : "employee.login_off", { entity: "user", entityId: u.id });
  res.json({ data: map(one(u.id)) });
});

router.post("/:id/invite", async (req, res) => {
  const u = one(req.params.id);
  if (!u || u.status !== "active") return bad(res, "Turn this employee's login on first.", 409);
  audit(req, "employee.invited", { entity: "user", entityId: u.id });
  const r = await invite(u);
  return r.sent || r.devLink ? res.json({ data: r }) : bad(res, "The email could not be sent.", 502);
});

router.get("/:id/activity", (req, res) => res.json({ data: db.prepare("SELECT action, meta, created_at FROM audit_logs WHERE actor_id = ? AND action IN ('employee.change', 'admin.login', 'admin.password_changed', 'employee.password_set') ORDER BY id DESC LIMIT 60").all(req.params.id).map((r) => ({ action: r.action, at: r.created_at, ...JSON.parse(r.meta || "{}") })) }));

export default router;
