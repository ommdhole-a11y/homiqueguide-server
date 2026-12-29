// Saved-search alerts (new home or lower price), the Monday owner report, lead
// scores and stale-listing checks.
import { nanoid } from "nanoid";
import db from "../db.js";
import { searchListings, cleanFilters } from "./search.js";
import { sendEmail, emailConfigured } from "../services/email.js";
import { randomToken } from "./security.js";
import { notify, wantsEmail } from "./notify.js";

const SITE = () => (process.env.SITE_URL || "https://homiqueguide.com").replace(/\/$/, "");
const API = () => (process.env.API_PUBLIC_URL || "https://api.homiqueguide.com").replace(/\/$/, "");
const DASH = () => (process.env.DASHBOARD_URL || "http://localhost:5174").replace(/\/$/, "");
const h = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const inr = (n) => (n >= 1e7 ? `₹${+(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `₹${+(n / 1e5).toFixed(2)} lakh` : `₹${Math.round(n).toLocaleString("en-IN")}`);

export function labelFor(f) {
  return [f.bhk != null && `${f.bhk} BHK`, f.type || (f.category === "land" ? "Plot" : "") || "Homes", f.purpose === "rent" ? "for rent" : f.purpose === "project" ? "in new projects" : f.purpose ? "for sale" : "", (f.locality || f.city) && `in ${[f.locality, f.city].filter(Boolean).join(", ")}`, f.maxPrice && `up to ${inr(f.maxPrice)}`].filter(Boolean).join(" ");
}

export function saveSearch(userId, filters) {
  const f = cleanFilters(filters);
  if (!f.city && !f.locality && !f.maxPrice && f.bhk == null) return { error: "Add a city, budget or BHK to save this search." };
  const json = JSON.stringify(f);
  const old = db.prepare("SELECT id FROM saved_searches WHERE user_id = ? AND filters = ?").get(userId, json);
  if (old) return { id: old.id };
  if (db.prepare("SELECT COUNT(*) n FROM saved_searches WHERE user_id = ?").get(userId).n >= 10) return { error: "You can save up to 10 searches. Delete one first." };
  const id = nanoid();
  db.transaction(() => {
    db.prepare("INSERT INTO saved_searches (id, user_id, label, filters, token) VALUES (?, ?, ?, ?, ?)").run(id, userId, labelFor(f), json, randomToken(18));
    // What is live now is not news: alert only on later homes and price cuts.
    const mark = db.prepare("INSERT INTO search_alerts (search_id, property_id, price) VALUES (?, ?, ?)");
    for (const { p } of searchListings(f, { limit: 2000 }).items) mark.run(id, p.id, p.price);
  })();
  return { id };
}

// Hourly. At most one email per person per day, covering all their searches.
export async function runAlerts() {
  const users = db.prepare("SELECT DISTINCT s.user_id AS id, u.name, u.email FROM saved_searches s JOIN users u ON u.id = s.user_id WHERE s.email = 1 AND u.deleted_at IS NULL AND u.status = 'active' AND NOT EXISTS (SELECT 1 FROM saved_searches x WHERE x.user_id = s.user_id AND x.last_sent_at > datetime('now','-23 hours'))").all();
  let sent = 0;
  for (const u of users) {
    const parts = [];
    for (const s of db.prepare("SELECT * FROM saved_searches WHERE user_id = ? AND email = 1").all(u.id)) {
      const hits = [];
      for (const { p } of searchListings(JSON.parse(s.filters), { limit: 2000 }).items) {
        if (p.owner_user_id === u.id) continue;
        const old = db.prepare("SELECT price FROM search_alerts WHERE search_id = ? AND property_id = ?").get(s.id, p.id);
        if (!old || p.price < old.price) hits.push({ p, was: old?.price });
      }
      if (hits.length) parts.push({ s, hits });
    }
    if (!parts.length) continue;
    const lines = parts.map(({ s, hits }) => ({ s, rows: hits.slice(0, 6).map(({ p, was }) => ({ t: p.title, d: `${inr(p.price)}${was ? ` (was ${inr(was)})` : ""}`, u: `${SITE()}/properties/${p.slug}` })) }));
    const off = (s) => `${API()}/api/public/alerts/stop?token=${s.token}`;
    try {
      if (emailConfigured()) {
        await sendEmail({
          to: u.email, subject: `${parts.reduce((n, x) => n + x.hits.length, 0)} new match(es) for your search`,
          text: lines.map((l) => `${l.s.label}\n${l.rows.map((r) => `- ${r.t}, ${r.d}\n  ${r.u}`).join("\n")}\nStop this alert: ${off(l.s)}`).join("\n\n"),
          html: `<p>Hi ${h(u.name)},</p>${lines.map((l) => `<h3>${h(l.s.label)}</h3><ul>${l.rows.map((r) => `<li><a href="${h(r.u)}">${h(r.t)}</a>, ${h(r.d)}</li>`).join("")}</ul><p style="font-size:12px;color:#888"><a href="${h(off(l.s))}">Stop this alert</a></p>`).join("")}<p>Do not pay any token before you visit.</p>`,
        });
      }
    } catch (e) {
      console.error("Alert email failed:", e.message);
      continue; // nothing is marked as sent, so it is tried again
    }
    db.transaction(() => {
      for (const { s, hits } of parts) {
        db.prepare("UPDATE saved_searches SET last_sent_at = datetime('now') WHERE id = ?").run(s.id);
        for (const { p } of hits) db.prepare("INSERT INTO search_alerts (search_id, property_id, price) VALUES (?, ?, ?) ON CONFLICT(search_id, property_id) DO UPDATE SET price = excluded.price, sent_at = datetime('now')").run(s.id, p.id, p.price);
      }
      db.prepare("INSERT INTO notifications (user_id, kind, title, body, link) VALUES (?, 'alert', 'New homes match your search', ?, '/searches')").run(u.id, parts.map((x) => x.s.label).join("; ").slice(0, 900));
    })();
    sent++;
  }
  return sent;
}

// Hot / Warm / Cold with the reason, from what the buyer actually did.
export function scoreLead(l) {
  const kinds = db.prepare("SELECT kind, COUNT(*) n FROM lead_activities WHERE lead_id = ? GROUP BY kind").all(l.id);
  const n = (k) => kinds.find((x) => x.kind === k)?.n || 0;
  if (["won", "lost"].includes(l.stage)) return { score: "", reason: "" };
  const why = [];
  let s = 0;
  const add = (ok, pts, text) => ok && ((s += pts), why.push(text));
  add(db.prepare("SELECT 1 FROM site_visits WHERE lead_id = ? AND status IN ('scheduled','completed')").get(l.id), 4, "visit booked");
  add(n("duplicate") > 0, 2, "contacted more than once");
  add(/\b(urgent|immediate|this week|today|tomorrow|ready to|token|jaldi|turant|loan (approved|sanctioned))/i.test(l.message), 2, "wants to move soon");
  add(/\d/.test(l.budget) || /\b\d+\s*(lakh|lac|cr|k)\b/i.test(l.message), 1, "shared a budget");
  add(l.source === "call_click", 1, "asked for the number");
  add(l.buyer_user_id, 1, "has an account");
  const days = (Date.now() - Date.parse(`${(l.updated_at || l.created_at).replace(" ", "T")}Z`)) / 864e5;
  if (days > 21) (s -= 3), why.push("quiet for 3 weeks");
  return { score: s >= 4 ? "hot" : s >= 2 ? "warm" : "cold", reason: why.join(", ") || "no strong sign yet" };
}
export function scoreLeads() {
  for (const l of db.prepare("SELECT * FROM leads WHERE deleted_at IS NULL AND property_id IS NOT NULL").all()) {
    const { score, reason } = scoreLead(l);
    if (score !== l.score || reason !== l.score_reason) db.prepare("UPDATE leads SET score = ?, score_reason = ? WHERE id = ?").run(score, reason, l.id);
  }
}

// What would help this listing, from its own data.
export function tipsFor(p) {
  const photos = db.prepare("SELECT COUNT(*) n FROM property_media WHERE property_id = ? AND kind = 'image'").get(p.id).n;
  const t = [];
  if (photos < 6) t.push(`Add more photos (you have ${photos}). Show the kitchen, bathrooms and the view.`);
  if (p.price_label === "high") t.push(`Your price is ${Math.round(p.price_diff_pct)}% above similar homes. A lower price can bring more enquiries.`);
  if ((p.description || "").length < 150) t.push("Write a longer description: floor, sunlight, parking, what is nearby.");
  if (!db.prepare("SELECT 1 FROM visit_slots WHERE property_id = ? AND starts_at > ?").get(p.id, new Date().toISOString())) t.push("Open some visit times so buyers can book on their own.");
  if (p.trust_score < 70) t.push("Verify your phone and upload a property document. Buyers contact checked listings first.");
  return t;
}

export async function weeklyReports() {
  const week = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const owners = db.prepare("SELECT DISTINCT u.id, u.name, u.email FROM users u JOIN properties p ON p.owner_user_id = u.id WHERE p.status = 'Active' AND p.deleted_at IS NULL AND u.deleted_at IS NULL AND u.status = 'active'").all();
  let n = 0;
  for (const u of owners) {
    if (!wantsEmail(u.id, "weekly_report") || !emailConfigured()) continue;
    const rows = db.prepare("SELECT * FROM properties WHERE owner_user_id = ? AND status = 'Active' AND deleted_at IS NULL LIMIT 20").all(u.id).map((p) => ({
      p, views: db.prepare("SELECT COUNT(*) n FROM property_views WHERE property_id = ? AND day >= ?").get(p.id, week).n,
      leads: db.prepare("SELECT COUNT(*) n FROM leads WHERE property_id = ? AND created_at >= ?").get(p.id, week).n, tip: tipsFor(p)[0],
    }));
    await sendEmail({
      to: u.email, subject: "Your listings this week",
      text: `${rows.map((r) => `${r.p.title}: ${r.views} views, ${r.leads} enquiries.${r.tip ? ` Tip: ${r.tip}` : ""}`).join("\n")}\n\n${DASH()}/properties\nStop these: Notifications > Preferences.`,
      html: `<p>Hi ${h(u.name)},</p><ul>${rows.map((r) => `<li><strong>${h(r.p.title)}</strong>: ${r.views} views, ${r.leads} enquiries.${r.tip ? `<br>Tip: ${h(r.tip)}` : ""}</li>`).join("")}</ul><p><a href="${DASH()}/properties">Open my listings</a></p><p style="font-size:12px;color:#888">Stop these in Notifications &gt; Preferences.</p>`,
    }).then((sent) => sent && n++).catch((e) => console.error("Weekly report failed:", e.message));
  }
  return n;
}

// Listings untouched for 60 days: ask once, hide a week later if no answer.
export function staleListings() {
  const old = db.prepare("SELECT * FROM properties WHERE owner_user_id IS NOT NULL AND status = 'Active' AND paused = 0 AND deleted_at IS NULL AND updated_at < datetime('now','-60 days')").all();
  for (const p of old) {
    const asked = db.prepare("SELECT created_at < datetime('now','-7 days') AS late FROM moderation_events WHERE property_id = ? AND action = 'availability_asked' AND created_at > ? ORDER BY created_at DESC").get(p.id, p.updated_at);
    if (!asked) {
      db.prepare("INSERT INTO moderation_events (property_id, action, note) VALUES (?, 'availability_asked', 'Is this still available?')").run(p.id);
      notify(p.owner_user_id, "property_moderation", "Is your property still available?", `${p.title}. Open it and tap “Still available”, or it will be hidden in 7 days.`, `/properties/${p.id}`);
    } else if (asked.late) {
      db.prepare("UPDATE properties SET paused = 1, status = 'Draft', updated_at = datetime('now') WHERE id = ?").run(p.id);
      db.prepare("INSERT INTO moderation_events (property_id, action, note) VALUES (?, 'paused', 'Hidden: no answer on availability')").run(p.id);
      notify(p.owner_user_id, "property_moderation", "Your listing is now hidden", `${p.title}. Resume it any time from My properties.`, `/properties/${p.id}`);
    }
  }
}
