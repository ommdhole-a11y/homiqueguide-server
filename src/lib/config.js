// Settings staff can change in the admin panel without a deploy. Defaults live
// here; app_config holds only what was changed.
import db from "../db.js";
import { STAMP_DUTY } from "./stampDuty.js";

export const DEFAULTS = {
  // Points per trust signal. They add up to 100.
  trust_weights: { phone: 20, email: 5, document: 25, photos: 15, price: 10, account_age: 5, no_reports: 10, visit: 10 },

  // Base lending rates move often: staff update this list. "source" is shown to users.
  bank_rates: [{ bank: "Typical home loan", rate: 8.5, source: "Planning figure. Ask your bank for its current rate." }],

  stamp_duty: STAMP_DUTY, // every state, see stampDuty.js

  // Messages we start on WhatsApp. free: only inside a chat the person opened in
  // the last 24 hours, which costs nothing. paid: any time, charged by Meta, up to both limits.
  wa_auto: { mode: "free", welcome: true, listing: true, nearby: true, package: true, weekly: true, perWeek: 3, dailyMax: 200, monthlyMax: 1000 },
};

export function getConfig(key) {
  const row = db.prepare("SELECT value FROM app_config WHERE key = ?").get(key);
  if (!row) return DEFAULTS[key];
  try {
    return JSON.parse(row.value);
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
    if (!value || !["free", "paid"].includes(value.mode) || ["welcome", "listing", "nearby", "package", "weekly"].some((k) => typeof value[k] !== "boolean") || !int(value.perWeek, 2, 3) || !int(value.dailyMax, 0, 100000) || !int(value.monthlyMax, 0, 1000000)) return "Check the numbers: 2 or 3 messages a week, and whole numbers for the limits.";
  }
  if (key === "stamp_duty") {
    const ok = Array.isArray(value?.regions) && value.regions.length && value.regions.every((r) => r?.code && r.label && Array.isArray(r.cities) && pct(r.registration) && (Array.isArray(r.slabs) ? r.slabs.length && r.slabs.every((s) => Array.isArray(s) && pct(s[1])) : pct(r.male) && pct(r.female)));
    if (!ok) return "Each region needs a code, label, cities, registration and either slabs or male/female rates.";
  }
  db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, JSON.stringify(value));
  return null;
}
