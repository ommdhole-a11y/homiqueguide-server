// Channel partner programme: applications and referral codes.
import { nanoid, customAlphabet } from "nanoid";
import db from "../db.js";
import { cleanString, normalizeEmail, normalizePhone } from "./validate.js";

const makeCode = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 7);

export const mapApplication = (a) => ({ id: a.id, name: a.name, city: a.city, businessName: a.business_name, status: a.status, note: a.note, code: a.status === "approved" ? a.code : null, commissionPct: a.commission_pct, createdAt: a.created_at });

// Finds this account's application. One sent before signing up is joined only
// when the account has proved it owns that phone or email.
export function applicationFor(u) {
  const mine = db.prepare("SELECT * FROM partner_applications WHERE user_id = ?").get(u.id);
  if (mine) return mine;
  const loose = db.prepare("SELECT * FROM partner_applications WHERE user_id IS NULL AND ((phone = ? AND ? = 1) OR (email = ? COLLATE NOCASE AND ? = 1)) ORDER BY created_at DESC LIMIT 1").get(u.phone || "-", u.phone_verified ? 1 : 0, u.email, u.email_verified ? 1 : 0);
  if (!loose) return null;
  db.prepare("UPDATE partner_applications SET user_id = ? WHERE id = ?").run(u.id, loose.id);
  if (loose.status === "approved") givePartnerRole(u.id);
  return { ...loose, user_id: u.id };
}
export const givePartnerRole = (userId) => db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'channel_partner')").run(userId);

export function apply(b, account) {
  const v = {
    name: cleanString(b.name, 100), phone: normalizePhone(b.phone), email: normalizeEmail(b.email), city: cleanString(b.city, 80), business: cleanString(b.businessName, 120),
    category: cleanString(b.category, 60), experience: cleanString(b.experience, 60), message: cleanString(b.message, 1000),
  };
  const f = {};
  if (v.name.length < 2) f.name = "Enter your name.";
  if (!v.phone) f.phone = "Enter a valid mobile number.";
  if (!v.email) f.email = "Enter a valid email address.";
  if (!v.city) f.city = "Enter your city.";
  if (b.consent !== true) f.consent = "Please agree so we can contact you.";
  if (Object.keys(f).length) return { fields: f };
  const open = (account && db.prepare("SELECT 1 FROM partner_applications WHERE user_id = ?").get(account.id)) || db.prepare("SELECT 1 FROM partner_applications WHERE (phone = ? OR email = ? COLLATE NOCASE) AND status <> 'rejected'").get(v.phone, v.email);
  if (open) return { duplicate: true };
  const id = nanoid();
  db.prepare("INSERT INTO partner_applications (id, user_id, name, phone, email, city, business_name, category, experience, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, account?.id || null, v.name, v.phone, v.email, v.city, v.business, v.category, v.experience, v.message);
  return { id };
}
export const newPartnerCode = () => {
  for (;;) {
    const c = `HG${makeCode()}`;
    if (!db.prepare("SELECT 1 FROM partner_applications WHERE code = ?").get(c)) return c;
  }
};
