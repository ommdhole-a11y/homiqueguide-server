import { Router } from "express";
import jwt from "jsonwebtoken";
import db from "../db.js";
import { mapUser } from "../mappers.js";
import { requireAuth, passwordMark, STAFF_ROLES } from "../middleware/auth.js";
import { rateLimit, audit } from "../lib/security.js";
import { checkPassword, hashPassword, upgradeHash } from "../lib/passwords.js";
import { passwordProblem } from "../lib/validate.js";

const router = Router();

const byId = (id) => db.prepare("SELECT * FROM users WHERE id = ?").get(id);
const makeToken = (user) =>
  jwt.sign({ sub: user.id, role: user.role, pm: passwordMark(user) }, process.env.JWT_SECRET, { expiresIn: "12h" });

// Admin panel login. Staff only; public accounts use /api/account.
router.post("/login", rateLimit({ name: "admin-login", limit: 10, windowMs: 15 * 60_000 }), async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required." });
  }

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).toLowerCase());
  const ok =
    user &&
    user.password_hash &&
    STAFF_ROLES.includes(user.role) &&
    user.status === 'active' &&
    !user.deleted_at &&
    (await checkPassword(password, user.password_hash));
  if (!ok) {
    audit(req, 'admin.login_failed', { actorId: user?.id || null, meta: { email: String(email).toLowerCase() } });
    return res.status(401).json({ error: "Invalid email or password." });
  }

  await upgradeHash(db, user, password);
  audit(req, "admin.login", { actorId: user.id });
  const token = makeToken(byId(user.id)); // read again: the stored hash may just have been upgraded

  return res.json({
    token,
    user: mapUser(user),
  });
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Staff change their own password. Other devices are signed out; this one gets a new token.
router.post("/password", requireAuth, rateLimit({ name: "admin-password", limit: 10, windowMs: 15 * 60_000 }), async (req, res) => {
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

export default router;
