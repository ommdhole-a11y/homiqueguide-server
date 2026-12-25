// Live listings around a point, nearest first. Used by the map, the city
// pages and every "near you" row on the site.
import db from "../db.js";
import { mapProperties } from "../mappers.js";
import { km, pointOf } from "./geo.js";

const FILTER = {
  buy: (p) => p.purpose === "sale" || p.purpose === "project", rent: (p) => p.purpose === "rent", projects: (p) => p.purpose === "project",
  commercial: (p) => p.category === "commercial", plots: (p) => p.category === "land",
};
export function nearby({ lat, lon, radius = 0, show = "", limit = 60 }) {
  const f = FILTER[show];
  const rows = db.prepare("SELECT * FROM properties WHERE region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 5000").all().filter((p) => !f || f(p));
  const list = rows.map((p) => ({ p, at: pointOf(p) })).filter((x) => x.at).map((x) => ({ ...x, d: km(lat, lon, x.at.lat, x.at.lon) })).filter((x) => !radius || x.d <= radius);
  const fresh = (p) => Boolean(p.featured_until && p.featured_until > new Date().toISOString());
  // Homes in the same town count as equally near, so a featured one can lead.
  list.sort((a, b) => Math.floor(a.d / 25) - Math.floor(b.d / 25) || fresh(b.p) - fresh(a.p) || a.d - b.d);
  const page = list.slice(0, limit);
  return { total: list.length, items: mapProperties(page.map(({ p }) => p)).map((p, i) => ({ ...p, distanceKm: Math.round(page[i].d * 10) / 10 })) };
}
