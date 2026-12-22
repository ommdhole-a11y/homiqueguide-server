// Settings staff can change in the admin panel without a deploy. Defaults live
// here; app_config holds only what was changed.
import db from "../db.js";

export const DEFAULTS = {
  // Points per trust signal. They add up to 100.
  trust_weights: { phone: 20, email: 5, document: 25, photos: 15, price: 10, account_age: 5, no_reports: 10, visit: 10 },

  // Base lending rates move often: staff update this list. "source" is shown to users.
  bank_rates: [{ bank: "Typical home loan", rate: 8.5, source: "Planning figure. Ask your bank for its current rate." }],

  // Stamp duty and registration on a home sale deed, percent of value.
  // Read 22 Dec 2026 from published comparison guides. State portals could not
  // be read, and the guides disagree on the states marked "check", so every
  // result is shown as an estimate. slabs: [up to value, percent].
  stamp_duty: {
    asOf: "2026-12-22",
    regions: [
      { code: "MH-MUM", label: "Mumbai (Maharashtra)", cities: ["mumbai"], male: 6, female: 5, joint: 6, registration: 1, registrationCap: 30000 },
      { code: "MH", label: "Pune, Nagpur (Maharashtra)", cities: ["pune", "nagpur", "nashik", "thane", "navi mumbai"], male: 7, female: 6, joint: 7, registration: 1, registrationCap: 30000 },
      { code: "KA", label: "Bengaluru (Karnataka)", cities: ["bangalore", "bengaluru"], slabs: [[2000000, 2], [4500000, 3], [null, 5]], dutySurchargePct: 12, registration: 2 },
      { code: "TG", label: "Hyderabad (Telangana)", cities: ["hyderabad"], male: 4, female: 4, joint: 4, extra: 1.5, extraLabel: "Transfer duty", registration: 0.5 },
      { code: "TN", label: "Chennai, Coimbatore (Tamil Nadu)", cities: ["chennai", "coimbatore"], male: 7, female: 7, joint: 7, registration: 2, check: "Guides differ on the registration fee (2% or 4%)." },
      { code: "WB", label: "Kolkata (West Bengal)", cities: ["kolkata"], slabs: [[10000000, 6], [null, 7]], registration: 1, check: "Guides differ on the slabs for West Bengal." },
      { code: "GJ", label: "Ahmedabad (Gujarat)", cities: ["ahmedabad"], male: 4.9, female: 3.9, joint: 4.9, registration: 1, registrationFemale: 0 },
      { code: "DL", label: "Delhi", cities: ["delhi", "new delhi", "delhi ncr"], male: 6, female: 4, joint: 5, registration: 1 },
      { code: "UP", label: "Noida, Ghaziabad (Uttar Pradesh)", cities: ["noida", "greater noida", "ghaziabad", "lucknow"], male: 7, female: 6, femaleUpTo: 10000000, joint: 7, registration: 1, check: "The women's rebate is reported only for homes up to ₹1 crore." },
      { code: "HR", label: "Gurugram, Faridabad (Haryana, urban)", cities: ["gurugram", "gurgaon", "faridabad"], male: 7, female: 5, joint: 6, registration: 1, registrationCap: 50000, check: "Registration in Haryana may follow slabs." },
    ],
  },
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
  if (key === "stamp_duty") {
    const ok = Array.isArray(value?.regions) && value.regions.length && value.regions.every((r) => r?.code && r.label && Array.isArray(r.cities) && pct(r.registration) && (Array.isArray(r.slabs) ? r.slabs.length && r.slabs.every((s) => Array.isArray(s) && pct(s[1])) : pct(r.male) && pct(r.female)));
    if (!ok) return "Each region needs a code, label, cities, registration and either slabs or male/female rates.";
  }
  db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, JSON.stringify(value));
  return null;
}
