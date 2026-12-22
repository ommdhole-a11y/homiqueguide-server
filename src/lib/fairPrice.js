// Fair Price Meter: price per sq ft against the area's median. Only real
// live listings count; with fewer than MIN_SAMPLES nothing is claimed.
import db from "../db.js";
import { offerRange } from "./propertyMath.js";
import { sameCity } from "./queryParser.js";

export const MIN_SAMPLES = 5;
const LIVE = "status = 'Active' AND paused = 0 AND deleted_at IS NULL AND moderation_status = 'approved' AND region = 'India'";
const TO_SQFT = { sqft: 1, sqm: 10.7639, sqyd: 9, acre: 43560 };

export function areaSqft(p) {
  const a = p.category === "land" ? p.plot_area : p.carpet_area || p.super_area;
  return a > 0 ? a * (TO_SQFT[p.area_unit || "sqft"] || 1) : null;
}
export const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function rebuildStats() {
  const rows = db.prepare(`SELECT city, locality, purpose, category, price, carpet_area, super_area, plot_area, area_unit FROM properties WHERE ${LIVE} AND price > 0 AND purpose IN ('sale','rent')`).all();
  const groups = new Map();
  for (const r of rows) {
    const area = areaSqft(r);
    if (!area || !r.city) continue;
    for (const loc of new Set([r.locality, ""])) {
      const k = JSON.stringify([sameCity(r.city)[0].toLowerCase(), loc.toLowerCase(), r.purpose, r.category]);
      if (!groups.has(k)) groups.set(k, { city: sameCity(r.city)[0], loc, r, v: [] });
      groups.get(k).v.push(r.price / area);
    }
  }
  db.transaction(() => {
    db.prepare("DELETE FROM locality_stats").run();
    const ins = db.prepare("INSERT INTO locality_stats (city, locality, purpose, category, median_sqft, samples) VALUES (?, ?, ?, ?, ?, ?)");
    for (const g of groups.values()) if (g.v.length >= MIN_SAMPLES) ins.run(g.city, g.loc, g.r.purpose, g.r.category, median(g.v), g.v.length);
  })();
}

export function statFor(p) {
  const q = db.prepare("SELECT * FROM locality_stats WHERE city = ? AND locality = ? AND purpose = ? AND category = ?");
  const city = sameCity(p.city)[0];
  const local = p.locality && q.get(city, p.locality, p.purpose, p.category);
  if (local) return { ...local, scope: "locality", place: p.locality };
  const wide = q.get(city, "", p.purpose, p.category);
  return wide ? { ...wide, scope: "city", place: city } : null;
}

export function fairPrice(p) {
  const area = areaSqft(p);
  const stat = p.price > 0 && area && p.purpose !== "project" ? statFor(p) : null;
  if (!stat) return { label: "", enough: false };
  const diff = ((p.price / area - stat.median_sqft) / stat.median_sqft) * 100;
  return {
    enough: true,
    label: diff <= -10 ? "low" : diff >= 10 ? "high" : "fair",
    diffPct: Math.round(diff * 10) / 10,
    perSqft: Math.round(p.price / area), medianSqft: Math.round(stat.median_sqft), samples: stat.samples, scope: stat.scope, place: stat.place,
    offer: p.purpose === "sale" ? offerRange({ price: p.price, area, medianSqft: stat.median_sqft }) : null,
  };
}
