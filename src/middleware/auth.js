import crypto from "crypto";
import jwt from "jsonwebtoken";
import { mapUser } from "../mappers.js";
import db from "../db.js";
import { BOX_KEYS as ALL_BOXES } from "../lib/mailbox.js";

// Roles allowed into the admin panel and its API. Public accounts (role
// "member") must never pass this check, whatever token they hold.
export const STAFF_ROLES = ["admin", "super_admin"];

// Admin tokens carry this short mark of the password they were made with, so
// changing the password logs out every other device.
export const passwordMark = (user) => crypto.createHash("sha256").update(String(user.password_hash || "")).digest("hex").slice(0, 16);

// People who only answer company mail. They pass requirePanel (login, own
// password, mail) and are refused everywhere else.
export const PANEL_ROLES = [...STAFF_ROLES, "mail_staff"];

const allow = (roles) => (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Authentication required." });
  }

  let user;
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    user = db.prepare("SELECT * FROM users WHERE id = ?").get(payload.sub);
    if (!user || !PANEL_ROLES.includes(user.role) || user.status !== 'active' || user.deleted_at) {
      return res.status(401).json({ error: "Invalid token." });
    }
    if (payload.pm && payload.pm !== passwordMark(user)) {
      return res.status(401).json({ error: "Your password was changed. Sign in again." });
    }
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
  if (!roles.includes(user.role)) return res.status(403).json({ error: "Your account can open only Mails." });
  req.user = mapUser(user);
  next();
};

// Every admin route uses requireAuth. Kept under the old name so existing
// routes stay protected without edits.
export const requireAuth = allow(STAFF_ROLES);
export const requirePanel = allow(PANEL_ROLES);

// Which company addresses this person may read and answer.
export function mailBoxesOf(user) {
  if (STAFF_ROLES.includes(user.role)) return { read: [...ALL_BOXES], reply: [...ALL_BOXES] };
  const given = db.prepare("SELECT box, can_reply FROM mail_access WHERE user_id = ?").all(user.id);
  const pick = (ok) => ALL_BOXES.filter((k) => given.some((r) => r.box === k && ok(r)));
  return { read: pick(() => true), reply: pick((r) => r.can_reply) };
}

// The link that lets a new person choose their password. Signed with its own
// key, so it is never a login; it dies when the password is set, or in 2 days.
const setupKey = () => `${process.env.JWT_SECRET}:staff-setup`;
const adminUrl = () => (process.env.ADMIN_URL || (process.env.NODE_ENV === "production" ? "https://admin.homiqueguide.com" : "http://localhost:5173")).replace(/\/$/, "");
export const setupLink = (user) => `${adminUrl()}/set-password#${jwt.sign({ sub: user.id, pm: passwordMark(user) }, setupKey(), { expiresIn: "48h" })}`;
export function setupUser(token) {
  try {
    const p = jwt.verify(String(token || ""), setupKey());
    const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'mail_staff' AND status = 'active' AND deleted_at IS NULL").get(p.sub);
    return u && p.pm === passwordMark(u) ? u : null;
  } catch {
    return null;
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
