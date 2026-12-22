// Seller packages. Only sellers ever see them; buyers and tenants never pay.
// Until PACKAGES_LIVE=true every seller keeps every tool free; only the
// "featured" placement needs an active package.
import db from "../db.js";
import { notify } from "./notify.js";

export const SELLER_ROLES = { owner: ["owner"], agent: ["agent", "broker", "agency"], developer: ["developer"] };
export const rolesFor = (userId) => db.prepare("SELECT role FROM user_roles WHERE user_id = ?").all(userId).map((r) => r.role);
export const audiencesOf = (userId) => {
  const r = rolesFor(userId);
  return Object.keys(SELLER_ROLES).filter((a) => SELLER_ROLES[a].some((x) => r.includes(x)));
};

export const mapPlan = (p) => ({
  code: p.code, audience: p.audience, name: p.name, description: p.description, price: p.price, durationDays: p.duration_days,
  features: JSON.parse(p.features), entitlements: JSON.parse(p.entitlements), refundPolicy: p.refund_policy, active: Boolean(p.active), sortOrder: p.sort_order,
});

export function activeSubs(userId) {
  return db.prepare("SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.user_id = ? AND s.status = 'active' AND s.ends_at > ? ORDER BY s.ends_at DESC").all(userId, new Date().toISOString());
}
export function featuredAllowance(userId) {
  return activeSubs(userId).reduce((n, s) => n + (JSON.parse(s.entitlements).featured_count || 0), 0);
}
export function hasEntitlement(userId, key) {
  if (key !== "featured_count" && process.env.PACKAGES_LIVE !== "true") return true;
  return activeSubs(userId).some((s) => Boolean(JSON.parse(s.entitlements)[key]));
}

export function activate(sub, plan) {
  const now = Date.now();
  db.prepare("UPDATE subscriptions SET status = 'active', starts_at = ?, ends_at = ?, entitlements = ? WHERE id = ?").run(new Date(now).toISOString(), new Date(now + plan.duration_days * 864e5).toISOString(), plan.entitlements, sub.id);
  notify(sub.user_id, "package", `${plan.name} is active`, `Valid for ${plan.duration_days} days.`, "/packages");
}

// Completed visits on the seller's listings since the package began.
export function visitsDone(s) {
  return db.prepare(
    `SELECT COUNT(*) n FROM site_visits v JOIN properties p ON p.id = v.property_id
     WHERE v.status = 'completed' AND (p.owner_user_id = @u OR p.created_by = @u) AND v.scheduled_at BETWEEN @a AND @b`
  ).get({ u: s.user_id, a: s.starts_at, b: s.ends_at }).n;
}

export function runPackages() {
  const now = new Date().toISOString();
  const soon = new Date(Date.now() + 3 * 864e5).toISOString();
  for (const s of db.prepare("SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.status = 'active' AND s.reminded_at IS NULL AND s.ends_at <= ? AND s.ends_at > ?").all(soon, now)) {
    notify(s.user_id, "package", `${s.name} ends soon`, `It ends on ${s.ends_at.slice(0, 10)}. Featured listings go back to normal after that.`, "/packages");
    db.prepare("UPDATE subscriptions SET reminded_at = ? WHERE id = ?").run(now, s.id);
  }
  for (const s of db.prepare("SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.status = 'active' AND s.ends_at <= ?").all(now)) {
    const target = JSON.parse(s.entitlements).target_visits;
    const missed = target && visitsDone(s) < target;
    db.prepare("UPDATE subscriptions SET status = ?, note = ? WHERE id = ?").run(missed ? "refund_due" : "expired", missed ? `${visitsDone(s)} of ${target} visits completed` : s.note, s.id);
    // Another active package may still cover some featured listings.
    let keep = featuredAllowance(s.user_id);
    for (const p of db.prepare("SELECT id FROM properties WHERE (owner_user_id = @u OR created_by = @u) AND featured_until > @now ORDER BY featured_until DESC").all({ u: s.user_id, now })) if (keep-- <= 0) db.prepare("UPDATE properties SET featured_until = NULL WHERE id = ?").run(p.id);
    notify(s.user_id, "package", `${s.name} has ended`, missed ? "The visit target was not met. Our team will contact you about the refund." : "", "/packages");
  }
}
