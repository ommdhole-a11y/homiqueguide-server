import crypto from "crypto";
import jwt from "jsonwebtoken";
import { mapUser } from "../mappers.js";
import db from "../db.js";
import { BOX_KEYS as ALL_BOXES } from "../lib/mailbox.js";
import { accessOf, refusal, sectionOf } from "../lib/staff.js";
import { audit } from "../lib/security.js";

// Roles allowed into the admin panel and its API. Public accounts (role
// "member") must never pass this check, whatever token they hold.
export const STAFF_ROLES = ["admin", "super_admin"];

// Admin tokens carry this short mark of the password they were made with, so
// changing the password logs out every other device.
export const passwordMark = (user) => crypto.createHash("sha256").update(String(user.password_hash || "")).digest("hex").slice(0, 16);

// Employees. requirePanel (login, own password, mail) lets them in; requireAuth
// lets them in only to the sections ticked for them (lib/staff.js).
export const PANEL_ROLES = [...STAFF_ROLES, "staff"];

// The user as the panel gets it: an employee with their access.
export const panelUser = (row) => (row.role === "staff" ? { ...mapUser(row), access: accessOf(row.id), mail: mailBoxesOf(row).read.length > 0 } : mapUser(row));

const allow = (bySection) => (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: "Authentication required." });
  }

  let user, mustChange = false;
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    user = db.prepare("SELECT * FROM users WHERE id = ?").get(payload.sub);
    if (!user || !PANEL_ROLES.includes(user.role) || user.status !== 'active' || user.deleted_at) {
      return res.status(401).json({ error: "Invalid token." });
    }
    if (payload.pm && payload.pm !== passwordMark(user)) {
      return res.status(401).json({ error: "Your password was changed. Sign in again." });
    }
    mustChange = Boolean(payload.mc);
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
  if (mustChange && req.baseUrl !== "/api/auth") {
    return res.status(403).json({ error: "Choose a new password first: this one is the default from the setup guide.", code: "change_password" });
  }
  req.user = { ...panelUser(user), ...(mustChange ? { mustChangePassword: true } : {}) };
  if (user.role === "staff") {
    const no = bySection && refusal(req.user.access, req);
    if (no) return res.status(403).json({ error: no });
    // What an employee changed, for the Employees page. Once per request: a request can pass two routers.
    if (!["GET", "HEAD"].includes(req.method) && !req.staffLogged) {
      req.staffLogged = true;
      const path = req.baseUrl + req.path;
      res.on("finish", () => { if (res.statusCode < 400 && !path.startsWith("/api/auth")) audit(req, "employee.change", { meta: { section: sectionOf(path), did: req.method === "DELETE" ? "deleted" : req.method === "POST" ? "added or acted" : "changed", path: path.slice(0, 160) } }); });
    }
  }
  next();
};

// Every admin route uses requireAuth. Kept under the old name so existing
// routes stay protected without edits.
export const requireAuth = allow(true);
export const requirePanel = allow(false);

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
    const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'staff' AND status = 'active' AND deleted_at IS NULL").get(p.sub);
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
