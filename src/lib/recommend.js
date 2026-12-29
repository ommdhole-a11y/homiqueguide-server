// Which package to suggest after a listing is saved. Rules are in the admin
// settings ("recommend"); hidden packages are never suggested.
import { nanoid } from "nanoid";
import db from "../db.js";
import { getConfig } from "./config.js";
import { audiencesOf, getPlan, mapPlan } from "./plans.js";
import { canBuy } from "./commerce.js";

export function recommend({ audience, urgency = "", need = "", category = "", purpose = "", city = "", price = 0, listings = 0 }) {
  for (const r of getConfig("recommend")) {
    if (r.audience !== audience) continue;
    if ((r.urgency && r.urgency !== urgency) || (r.need && r.need !== need) || (r.category && r.category !== category) || (r.purpose && r.purpose !== purpose)) continue;
    if (r.city && r.city.toLowerCase() !== city.toLowerCase()) continue;
    if ((r.minPrice && price < r.minPrice) || (r.minListings && listings < r.minListings)) continue;
    const p = getPlan(r.plan);
    if (p?.active) return { plan: p, reason: r.reason || "" };
  }
  return null;
}

// For one listing. Null when there is nothing useful to offer: dismissed
// before, already promoted, account package running, or nothing on sale.
export function recommendFor(userId, p, answers = {}, { again = false } = {}) {
  const mine = audiencesOf(userId);
  const audience = p.listed_by === "builder" || (mine.includes("developer") && p.purpose === "project") ? "developer" : mine.includes("agent") ? "agent" : "owner";
  const old = db.prepare("SELECT * FROM package_recommendations WHERE user_id = ? AND property_id = ?").get(userId, p.id);
  if (!again && old && old.result !== "shown") return null;
  const running = db.prepare("SELECT s.property_id, l.audience FROM subscriptions s JOIN plans l ON l.code = s.plan_code WHERE s.user_id = ? AND s.status IN ('active','waiting') AND (s.property_id = ? OR s.property_id IS NULL)").all(userId, p.id);
  if (running.some((s) => s.property_id === p.id || s.audience === audience)) return null;
  const listings = db.prepare("SELECT COUNT(*) n FROM properties WHERE (owner_user_id = @u OR created_by = @u) AND deleted_at IS NULL").get({ u: userId }).n;
  const r = recommend({ audience, urgency: answers.urgency, need: answers.need, category: p.category, purpose: p.purpose, city: p.city || "", price: p.price || 0, listings });
  // Nothing to offer when it is free, or when it has a price but cannot be bought yet.
  if (!r || r.plan.price_paise === 0 || (r.plan.price_paise > 0 && !canBuy(r.plan))) return null;
  db.prepare(`INSERT INTO package_recommendations (id, user_id, property_id, plan_code, answers) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, property_id) WHERE property_id IS NOT NULL DO UPDATE SET plan_code = excluded.plan_code, answers = excluded.answers, updated_at = datetime('now')`).run(nanoid(), userId, p.id, r.plan.code, JSON.stringify(answers));
  return { audience, reason: r.reason, plan: { ...mapPlan(r.plan), canBuy: canBuy(r.plan) } };
}
