import crypto from "crypto";
import jwt from "jsonwebtoken";
import { mapUser } from "../mappers.js";
import db from "../db.js";

// Roles allowed into the admin panel and its API. Public accounts (role
// "member") must never pass this check, whatever token they hold.
export const STAFF_ROLES = ["admin", "super_admin"];

// Admin tokens carry this short mark of the password they were made with, so
// changing the password logs out every other device.
export const passwordMark = (user) => crypto.createHash("sha256").update(String(user.password_hash || "")).digest("hex").slice(0, 16);

// Every admin route uses this. Kept under the old name so existing routes
// stay protected without edits.
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Authentication required." });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(payload.sub);
    if (!user || !STAFF_ROLES.includes(user.role) || user.status !== 'active' || user.deleted_at) {
      return res.status(401).json({ error: "Invalid token." });
    }
    if (payload.pm && payload.pm !== passwordMark(user)) {
      return res.status(401).json({ error: "Your password was changed. Sign in again." });
    }
    req.user = mapUser(user);
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
}

export const requireAdmin = requireAuth;

export function normalizeRegion(value) {
  const map = {
    india: "India",
    uk: "UK",
    us: "US",
    usa: "US",
    "united states": "US",
  };
  if (!value) return null;
  const key = String(value).trim().toLowerCase();
  return map[key] || ["India", "UK", "US"].find((r) => r.toLowerCase() === key) || null;
}
