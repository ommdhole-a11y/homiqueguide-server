import { Router } from "express";
import jwt from "jsonwebtoken";
import db from "../db.js";
import { panelUser, requirePanel, passwordMark, setupUser, PANEL_ROLES } from "../middleware/auth.js";
import { rateLimit, audit, isProduction } from "../lib/security.js";
import { checkPassword, hashPassword, upgradeHash } from "../lib/passwords.js";
import { passwordProblem } from "../lib/validate.js";

const router = Router();

const byId = (id) => db.prepare("SELECT * FROM users WHERE id = ?").get(id);
// Passwords printed in our own setup guide. On the live server such a login can
// only be used to choose a new one (middleware/auth.js).
const isKnown = (password) => isProduction() && ["admin123", "change-me"].includes(password);
const makeToken = (user, mustChange = false) =>
  jwt.sign({ sub: user.id, role: user.role, pm: passwordMark(user), ...(mustChange ? { mc: 1 } : {}) }, process.env.JWT_SECRET, { expiresIn: "12h" });

// Admin panel login. Staff only; public accounts use /api/account.
router.post("/login", rateLimit({ name: "admin-login", limit: 10, windowMs: 15 * 60_000 }), async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required." });
  }

  // Employees may type their ID (HQ101) in place of the email.
  const typed = String(email).trim();
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(typed.toLowerCase())
    || db.prepare("SELECT u.* FROM users u JOIN staff_profiles s ON s.user_id = u.id WHERE s.code = ?").get(typed.toUpperCase());
  const ok =
    user &&
    user.password_hash &&
    PANEL_ROLES.includes(user.role) &&
    user.status === 'active' &&
    !user.deleted_at &&
    (await checkPassword(password, user.password_hash));
  if (!ok) {
    audit(req, 'admin.login_failed', { actorId: user?.id || null, meta: { email: String(email).toLowerCase() } });
    return res.status(401).json({ error: "Invalid email, employee ID or password." });
  }

  await upgradeHash(db, user, password);
  db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);
  audit(req, "admin.login", { actorId: user.id });
  const mustChange = isKnown(password);
  const token = makeToken(byId(user.id), mustChange); // read again: the stored hash may just have been upgraded

  return res.json({
    token,
    user: { ...panelUser(user), ...(mustChange ? { mustChangePassword: true } : {}) },
  });
});

router.get("/me", requirePanel, (req, res) => {
  res.json({ user: req.user });
});

// Staff change their own password. Other devices are signed out; this one gets a new token.
router.post("/password", requirePanel, rateLimit({ name: "admin-password", limit: 10, windowMs: 15 * 60_000 }), async (req, res) => {
  const current = String(req.body?.currentPassword || "");
  const next = String(req.body?.newPassword || "");
  const user = byId(req.user.id);
  const fields = {};
  if (!(await checkPassword(current, user.password_hash))) fields.currentPassword = "This is not your current password.";
  const problem = next.length < 10 ? "Use at least 10 characters." : passwordProblem(next);
  if (problem) fields.newPassword = problem;
  else if (next === current) fields.newPassword = "Choose a password different from the current one.";
  if (Object.keys(fields).length) {
    if (fields.currentPassword) audit(req, "admin.password_change_failed", { actorId: user.id });
    return res.status(400).json({ error: "Please fix the highlighted fields.", fields });
  }
  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(await hashPassword(next), user.id);
  audit(req, "admin.password_changed", { actorId: user.id });
  res.json({ token: makeToken(byId(user.id)) });
});

// An employee chooses their password from the emailed link.
router.post("/setup", rateLimit({ name: "staff-setup", limit: 10, windowMs: 15 * 60_000 }), async (req, res) => {
  const user = setupUser(req.body?.token);
  if (!user) return res.status(400).json({ error: "This link was used already or has expired. Ask the admin for a new one." });
  const next = String(req.body?.password || "");
  const problem = next.length < 10 ? "Use at least 10 characters." : passwordProblem(next);
  if (problem) return res.status(400).json({ error: problem, fields: { password: problem } });
  // Only if nobody used the link in the meantime.
  const done = db.prepare("UPDATE users SET password_hash = ?, email_verified = 1, updated_at = datetime('now') WHERE id = ? AND password_hash = ?").run(await hashPassword(next), user.id, user.password_hash);
  if (!done.changes) return res.status(400).json({ error: "This link was used already." });
  audit(req, "employee.password_set", { actorId: user.id });
  res.json({ data: { email: user.email } });
});

export default router;
