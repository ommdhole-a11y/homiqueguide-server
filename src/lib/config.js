// Settings staff can change in the admin panel without a deploy. Defaults live
// here; app_config holds only what was changed.
import db from "../db.js";
import { STAMP_DUTY } from "./stampDuty.js";

export const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export const DEFAULTS = {
  // Points per trust signal. They add up to 100.
  trust_weights: { phone: 20, email: 5, document: 25, photos: 15, price: 10, account_age: 5, no_reports: 10, visit: 10 },

  // Base lending rates move often: staff update this list. "source" is shown to users.
  bank_rates: [{ bank: "Typical home loan", rate: 8.5, source: "Planning figure. Ask your bank for its current rate." }],

  stamp_duty: STAMP_DUTY, // every state, see stampDuty.js

  // Messages we start on WhatsApp. free: only inside a chat the person opened in
  // the last 24 hours, which costs nothing. paid: any time, charged by Meta, up to both limits.
  wa_auto: { mode: "free", receipt: true, receiptPaid: false, welcome: true, listing: true, nearby: true, package: true, weekly: true, perWeek: 3, dailyMax: 200, monthlyMax: 1000 },

  // Selling packages. Nothing can be bought until salesOpen is on and
  // salesBlockers() in lib/commerce.js finds nothing missing.
  commerce: { salesOpen: false, whatsappAlerts: false, sellerName: "", gstin: "", address: "", state: "", sac: "", invoicePrefix: "HQ" },
  // What a package lead is. Shown to buyers and saved with every order.
  lead_rules: { definition: "", delivery: "", unused: "", reportDays: 3, duplicateDays: 30 },
  // Which package to suggest: the first row that fits wins (lib/recommend.js).
  recommend: [
    { audience: "owner", urgency: "urgent", plan: "owner_premium", reason: "You want to close soon: a month with a campaign." },
    { audience: "owner", category: "commercial", minPrice: 20000000, plan: "owner_complete", reason: "High-value commercial property needs longer visibility." },
    { audience: "owner", urgency: "more", plan: "owner_boost", reason: "Three months of extra visibility." },
    { audience: "owner", plan: "owner_featured", reason: "A simple start with a featured place." },
    { audience: "agent", need: "elite", plan: "agent_elite", reason: "Made for a large brokerage." },
    { audience: "agent", need: "high", plan: "agent_premium", reason: "You need a high number of leads." },
    { audience: "agent", need: "medium", plan: "agent_growth", reason: "You need a steady flow of leads." },
    { audience: "agent", minListings: 10, plan: "agent_growth", reason: "You already manage many listings." },
    { audience: "agent", plan: "agent_starter_plan", reason: "A good first package for a broker." },
    { audience: "developer", minListings: 4, plan: "builder_elite", reason: "You manage several projects." },
    { audience: "developer", plan: "builder_growth", reason: "Three months of promotion for active projects." },
  ],
};

export function getConfig(key) {
  const row = db.prepare("SELECT value FROM app_config WHERE key = ?").get(key);
  if (!row) return DEFAULTS[key];
  try {
    const v = JSON.parse(row.value);
    // Switches added later keep their default until staff save the page again.
    return key === "wa_auto" ? { ...DEFAULTS.wa_auto, ...v } : v;
  } catch {
    return DEFAULTS[key];
  }
}

// Returns an error message, or null when saved.
export function setConfig(key, value) {
  if (!(key in DEFAULTS)) return "Unknown setting.";
  const pct = (n) => typeof n === "number" && n >= 0 && n <= 30;
  if (key === "trust_weights") {
    const keys = Object.keys(DEFAULTS.trust_weights);
    if (!value || keys.some((k) => !Number.isInteger(value[k]) || value[k] < 0) || keys.reduce((n, k) => n + value[k], 0) !== 100) return "Every signal needs a whole number and the total must be 100.";
  }
  if (key === "bank_rates" && !(Array.isArray(value) && value.length && value.length <= 40 && value.every((b) => b?.bank && pct(b.rate) && b.rate > 0))) return "Each row needs a bank name and a rate.";
  if (key === "wa_auto") {
    const int = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
    if (!value || !["free", "paid"].includes(value.mode) || ["receipt", "receiptPaid", "welcome", "listing", "nearby", "package", "weekly"].some((k) => typeof value[k] !== "boolean") || !int(value.perWeek, 2, 3) || !int(value.dailyMax, 0, 100000) || !int(value.monthlyMax, 0, 1000000)) return "Check the numbers: 2 or 3 messages a week, and whole numbers for the limits.";
  }
  if (key === "commerce") {
    const text = (v, n) => typeof v === "string" && v.length <= n;
    if (!value || typeof value.salesOpen !== "boolean" || typeof value.whatsappAlerts !== "boolean" || !text(value.sellerName, 120) || !text(value.address, 300) || !text(value.state, 60)) return "Check the business details.";
    if (value.gstin && !GSTIN.test(value.gstin)) return "The GSTIN is not valid. It has 15 letters and numbers.";
    if (value.gstin && (!value.address || !value.state || !/^\d{4,8}$/.test(value.sac || ""))) return "With a GSTIN, also fill the address, state and SAC code.";
    if (!/^[A-Z]{2,3}$/.test(value.invoicePrefix || "")) return "The invoice prefix is 2 or 3 capital letters.";
  }
  if (key === "lead_rules") {
    if (!value || ["definition", "delivery", "unused"].some((k) => typeof value[k] !== "string" || value[k].length > 1000) || !Number.isInteger(value.reportDays) || value.reportDays < 1 || value.reportDays > 30 || !Number.isInteger(value.duplicateDays) || value.duplicateDays < 1 || value.duplicateDays > 365) return "Check the lead rules: texts up to 1,000 letters, 1 to 30 days to report, 1 to 365 days for duplicates.";
  }
  if (key === "recommend") {
    const codes = new Set(db.prepare("SELECT code FROM plans").all().map((p) => p.code));
    if (!Array.isArray(value) || value.length > 60 || !value.every((r) => ["owner", "agent", "developer"].includes(r?.audience) && codes.has(r.plan))) return "Every row needs an audience and an existing package code.";
  }
  if (key === "stamp_duty") {
    const ok = Array.isArray(value?.regions) && value.regions.length && value.regions.every((r) => r?.code && r.label && Array.isArray(r.cities) && pct(r.registration) && (Array.isArray(r.slabs) ? r.slabs.length && r.slabs.every((s) => Array.isArray(s) && pct(s[1])) : pct(r.male) && pct(r.female)));
    if (!ok) return "Each region needs a code, label, cities, registration and either slabs or male/female rates.";
  }
  db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, JSON.stringify(value));
  return null;
}
