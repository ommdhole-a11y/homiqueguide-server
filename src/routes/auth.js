import { Router } from "express";
import jwt from "jsonwebtoken";
import db from "../db.js";
import { mapUser } from "../mappers.js";
import { requireAuth, STAFF_ROLES } from "../middleware/auth.js";
import { rateLimit, audit } from "../lib/security.js";
import { checkPassword, upgradeHash } from "../lib/passwords.js";

const router = Router();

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
  const token = jwt.sign(
    { sub: user.id, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: "12h" }
  );

  return res.json({
    token,
    user: mapUser(user),
  });
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

export default router;
