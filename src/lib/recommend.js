// Which package to suggest after a listing is saved. Rules are in the admin
// settings ("recommend"); hidden packages are never suggested.
import { nanoid } from "nanoid";
import db from "../db.js";
import { getConfig } from "./config.js";
import { audiencesOf, getPlan, mapPlan } from "./plans.js";
import { canBuy } from "./commerce.js";
import { notify } from "./notify.js";
import { queueLiveOffer } from "./waCampaign.js";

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

// A listing just went live: one notification (with its email) and, for people who
// agreed to WhatsApp updates, one message. Both open the same popup again.
// Owners get it once per listing. A broker or builder package covers the whole
// account, so they get it once in 30 days however many listings they post.
export function offerAfterLive(propertyId) {
  const p = db.prepare("SELECT * FROM properties WHERE id = ? AND region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL").get(propertyId);
  const user = p && db.prepare("SELECT id, name, phone FROM users WHERE id = ? AND status = 'active' AND deleted_at IS NULL").get(p.owner_user_id || p.created_by);
  if (!user || !audiencesOf(user.id).length) return;
  const link = `/properties?promote=${p.id}`;
  if (db.prepare("SELECT 1 FROM notifications WHERE user_id = ? AND link = ?").get(user.id, link)) return;
  const old = db.prepare("SELECT answers FROM package_recommendations WHERE user_id = ? AND property_id = ?").get(user.id, p.id);
  const r = recommendFor(user.id, p, old ? JSON.parse(old.answers) : {}, { again: true });
  if (!r || (r.audience !== "owner" && db.prepare("SELECT 1 FROM notifications WHERE user_id = ? AND link LIKE '/properties?promote=%' AND created_at > datetime('now','-30 days')").get(user.id))) return;
  const { plan } = r;
  const offer = `${plan.name}${plan.price ? `, \u20b9${plan.price.toLocaleString("en-IN")} for ${plan.durationDays} days` : ""}`;
  const title = r.audience === "agent" ? "Get more leads for your listings" : r.audience === "developer" ? "Bring more buyers to your project" : p.purpose === "rent" ? "Want to rent out your property faster?" : "Want to sell your property faster?";
  notify(user.id, "package", title, `${p.title} is live. Suggested for you: ${offer}${plan.leads ? `, ${plan.leads} leads` : ""}. Your free listing continues either way.`, link);
  queueLiveOffer(user, p, offer);
}
