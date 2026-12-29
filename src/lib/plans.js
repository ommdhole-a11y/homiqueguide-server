// Packages and what an account gets from them. Buyers and tenants never pay.
// Until PACKAGES_LIVE=true every seller keeps every tool free; only promoted
// places and package leads need a purchase. Buying lives in lib/commerce.js.
import { nanoid } from "nanoid";
import db from "../db.js";
import { notify } from "./notify.js";

export const AUDIENCES = ["owner", "agent", "developer", "partner"];
export const SELLER_ROLES = { owner: ["owner"], agent: ["agent", "broker", "agency"], developer: ["developer"], partner: ["channel_partner"] };
export const rolesFor = (userId) => db.prepare("SELECT role FROM user_roles WHERE user_id = ?").all(userId).map((r) => r.role);
export const audiencesOf = (userId) => {
  const r = rolesFor(userId);
  return Object.keys(SELLER_ROLES).filter((a) => SELLER_ROLES[a].some((x) => r.includes(x)));
};
export const getPlan = (code) => db.prepare("SELECT * FROM plans WHERE code = ?").get(String(code || ""));

export const leadLabel = (p) => (!p.lead_min ? "" : p.lead_max ? `${p.lead_min}–${p.lead_max}` : `${p.lead_min}+`);
export const mapPlan = (p) => ({
  code: p.code, audience: p.audience, name: p.name, description: p.description, price: p.price, durationDays: p.duration_days,
  gstRate: p.gst_rate, gstInclusive: Boolean(p.gst_inclusive), leadMin: p.lead_min, leadMax: p.lead_max, leads: leadLabel(p),
  features: JSON.parse(p.features), entitlements: JSON.parse(p.entitlements), refundPolicy: p.refund_policy, popular: Boolean(p.popular), active: Boolean(p.active), sortOrder: p.sort_order,
});
// One property gets the promotion, so checkout must know which.
export const needsProperty = (p) => (JSON.parse(p.entitlements).promotions || []).length > 0;

export function activeSubs(userId) {
  return db.prepare("SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.user_id = ? AND s.status = 'active' AND s.ends_at > ? ORDER BY s.ends_at DESC").all(userId, new Date().toISOString());
}
export function featuredAllowance(userId) {
  return activeSubs(userId).reduce((n, s) => n + (JSON.parse(s.entitlements).featured_count || 0), 0);
}
// Places taken from the account's allowance; a listing with its own promotion does not use one.
const OWN_PROMO = "EXISTS (SELECT 1 FROM promotions m WHERE m.property_id = p.id AND m.type = 'featured' AND m.status = 'active')";
export const hasOwnPromotion = (id) => Boolean(db.prepare(`SELECT 1 FROM properties p WHERE p.id = ? AND ${OWN_PROMO}`).get(id));
export const featuredUsed = (userId, exceptId = "") => db.prepare(
  `SELECT COUNT(*) n FROM properties p WHERE (p.owner_user_id = @me OR p.created_by = @me) AND p.featured_until > @now AND p.id <> @id AND p.deleted_at IS NULL AND NOT ${OWN_PROMO}`
).get({ me: userId, now: new Date().toISOString(), id: exceptId }).n;
export function hasEntitlement(userId, key) {
  if (!["featured_count", "landing_page"].includes(key) && process.env.PACKAGES_LIVE !== "true") return true;
  return activeSubs(userId).some((s) => Boolean(JSON.parse(s.entitlements)[key]));
}

// ------------------------------------------------ promotions

export function setPromotion(id, status, note = "", actorId = null) {
  db.prepare("UPDATE promotions SET status = ? WHERE id = ?").run(status, id);
  db.prepare("INSERT INTO promotion_events (promotion_id, actor_id, status, note) VALUES (?, ?, ?, ?)").run(id, actorId, status, note);
}
export function endPromotions(subId, status, note = "") {
  for (const m of db.prepare("SELECT id FROM promotions WHERE subscription_id = ? AND status IN ('pending','active','paused')").all(subId)) setPromotion(m.id, status, note);
}
// Featured until the latest running promotion of this listing ends.
export function refreshFeatured(propertyId) {
  const end = db.prepare("SELECT MAX(ends_at) e FROM promotions WHERE property_id = ? AND type = 'featured' AND status = 'active'").get(propertyId).e;
  db.prepare("UPDATE properties SET featured_until = ? WHERE id = ?").run(end, propertyId);
}

// ------------------------------------------------ start, end

// A paid package is "waiting" first. It starts at once unless its listing is
// not live yet, or the same package is still running; then no paid day is lost.
export function addSubscription({ userId, plan, orderId, propertyId, amountPaise }) {
  const id = nanoid();
  db.prepare("INSERT INTO subscriptions (id, user_id, plan_code, order_id, property_id, status, amount_paise, days, lead_min, lead_max, entitlements) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)")
    .run(id, userId, plan.code, orderId, propertyId || null, amountPaise, plan.duration_days, plan.lead_min, plan.lead_max, plan.entitlements);
  if (propertyId) for (const type of JSON.parse(plan.entitlements).promotions || []) {
    const pid = nanoid();
    db.prepare("INSERT INTO promotions (id, user_id, property_id, subscription_id, type) VALUES (?, ?, ?, ?, ?)").run(pid, userId, propertyId, id, type);
    db.prepare("INSERT INTO promotion_events (promotion_id, status, note) VALUES (?, 'pending', 'Paid')").run(pid);
  }
  return id;
}
export function startWaiting() {
  const now = new Date();
  const rows = db.prepare(`SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.status = 'waiting' ORDER BY s.created_at, s.rowid`).all();
  for (const s of rows) {
    if (s.property_id && !db.prepare("SELECT 1 FROM properties WHERE id = ? AND status = 'Active' AND paused = 0 AND deleted_at IS NULL").get(s.property_id)) continue;
    if (db.prepare("SELECT 1 FROM subscriptions WHERE user_id = ? AND plan_code = ? AND property_id IS ? AND status = 'active' AND ends_at > ?").get(s.user_id, s.plan_code, s.property_id, now.toISOString())) continue;
    const ends = new Date(now.getTime() + s.days * 864e5).toISOString();
    db.transaction(() => {
      db.prepare("UPDATE subscriptions SET status = 'active', starts_at = ?, ends_at = ? WHERE id = ?").run(now.toISOString(), ends, s.id);
      for (const m of db.prepare("SELECT id FROM promotions WHERE subscription_id = ? AND status = 'pending'").all(s.id)) {
        db.prepare("UPDATE promotions SET starts_at = ?, ends_at = ? WHERE id = ?").run(now.toISOString(), ends, m.id);
        setPromotion(m.id, "active", "Started");
      }
      if (s.property_id) refreshFeatured(s.property_id);
    })();
    notify(s.user_id, "package", `${s.name} is active`, `Valid for ${s.days} days.`, "/packages");
  }
}
// Payments typed in before orders existed (UTR on the subscription itself).
export function activate(sub, plan) {
  db.prepare("UPDATE subscriptions SET status = 'waiting', days = ?, entitlements = ? WHERE id = ?").run(plan.duration_days, plan.entitlements, sub.id);
  startWaiting();
}

// Completed visits on the seller's listings since the package began.
export function visitsDone(s) {
  return db.prepare(
    `SELECT COUNT(*) n FROM site_visits v JOIN properties p ON p.id = v.property_id
     WHERE v.status = 'completed' AND (p.owner_user_id = @u OR p.created_by = @u) AND v.scheduled_at BETWEEN @a AND @b`
  ).get({ u: s.user_id, a: s.starts_at, b: s.ends_at }).n;
}
export const leadsDelivered = (subId) => db.prepare("SELECT COUNT(*) n FROM lead_allocations WHERE subscription_id = ? AND status <> 'replaced'").get(subId).n;

export function runPackages() {
  const now = new Date().toISOString();
  const soon = new Date(Date.now() + 3 * 864e5).toISOString();
  for (const s of db.prepare("SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.status = 'active' AND s.reminded_at IS NULL AND s.ends_at <= ? AND s.ends_at > ?").all(soon, now)) {
    notify(s.user_id, "package", `${s.name} ends soon`, `It ends on ${s.ends_at.slice(0, 10)}. Promoted listings go back to normal after that.`, "/packages");
    db.prepare("UPDATE subscriptions SET reminded_at = ? WHERE id = ?").run(now, s.id);
  }
  for (const s of db.prepare("SELECT s.*, p.name FROM subscriptions s JOIN plans p ON p.code = s.plan_code WHERE s.status = 'active' AND s.ends_at <= ?").all(now)) {
    const target = JSON.parse(s.entitlements).target_visits;
    const missed = target && visitsDone(s) < target;
    db.transaction(() => {
      db.prepare("UPDATE subscriptions SET status = ?, note = ? WHERE id = ?").run(missed ? "refund_due" : "expired", missed ? `${visitsDone(s)} of ${target} visits completed` : s.note, s.id);
      endPromotions(s.id, "expired", "Package ended");
      if (s.property_id) refreshFeatured(s.property_id);
      // Another active package may still cover some featured listings.
      let keep = featuredAllowance(s.user_id);
      for (const p of db.prepare(`SELECT p.id FROM properties p WHERE (p.owner_user_id = @u OR p.created_by = @u) AND p.featured_until > @now AND NOT ${OWN_PROMO} ORDER BY p.featured_until DESC`).all({ u: s.user_id, now })) if (keep-- <= 0) db.prepare("UPDATE properties SET featured_until = NULL WHERE id = ?").run(p.id);
    })();
    const got = s.lead_min ? leadsDelivered(s.id) : 0;
    notify(s.user_id, "package", `${s.name} has ended`, missed ? "The visit target was not met. Our team will contact you about the refund." : s.lead_min ? (got < s.lead_min ? `${got} of ${s.lead_min} leads were delivered. We keep sending the rest at no extra cost.` : `${got} package leads were delivered.`) : "", "/packages");
  }
  startWaiting();
}
