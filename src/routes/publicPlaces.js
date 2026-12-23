// Cities, areas, "where am I", listings near a point and local approvals.
// Mounted at /api/public (India only). Open data in, no account needed.
import { Router } from "express";
import db from "../db.js";
import { rateLimit, clientIp, isTrustedServer } from "../lib/security.js";
import { CITIES, STATES, cityBySlug, bigCityNear, cityOfIp, findCity, nearestCity, placeSlug, searchAreas, searchCities } from "../lib/geo.js";
import { approvalsFor } from "../lib/approvals.js";
import { nearby } from "../lib/nearby.js";

const router = Router();
const limit = rateLimit({ name: "places", limit: 240, windowMs: 60_000, skip: isTrustedServer });
router.use(["/india/places", "/india/nearby"], limit);

const view = (c, n) => c && { slug: c.slug, name: c.name, state: c.state, lat: c.lat, lon: c.lon, ...(n === undefined ? {} : { listings: n }) };
function counts() {
  const m = {};
  for (const r of db.prepare("SELECT city, state, COUNT(*) n FROM properties WHERE region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL AND city <> '' GROUP BY city COLLATE NOCASE, state").all()) {
    const c = findCity(r.city, r.state);
    if (c) m[c.slug] = (m[c.slug] || 0) + r.n;
  }
  return m;
}
const point = (q) => {
  const lat = Number(q.lat); const lon = Number(q.lon);
  return q.lat && q.lon && lat > 6 && lat < 38 && lon > 68 && lon < 98 ? { lat, lon } : null;
};

router.get("/india/places/cities", (req, res) => {
  const n = counts();
  res.json({ data: searchCities(String(req.query.q || "").slice(0, 60), Math.min(Number(req.query.limit) || 12, 60)).map((c) => view(c, n[c.slug] || 0)) });
});
// Every city with live homes, plus all states with their towns for the sitemap.
router.get("/india/places/live", (_req, res) => {
  const n = counts();
  res.json({ data: Object.entries(n).map(([slug, k]) => view(cityBySlug(slug), k)).sort((a, b) => b.listings - a.listings) });
});
router.get("/india/places/states", (_req, res) => res.json({ data: STATES.map((s) => ({ name: s, slug: placeSlug(s), cities: CITIES.filter((c) => c.state === s).slice(0, 40).map((c) => ({ slug: c.slug, name: c.name })) })) }));
router.get("/india/places/city/:slug", (req, res) => {
  const c = cityBySlug(req.params.slug) || findCity(req.params.slug);
  if (!c) return res.status(404).json({ error: "City not found." });
  res.json({ data: { ...view(c, counts()[c.slug] || 0), alt: c.alt, near: CITIES.filter((x) => x.slug !== c.slug && x.pop > 60_000).map((x) => ({ x, d: (x.lat - c.lat) ** 2 + (x.lon - c.lon) ** 2 })).sort((a, b) => a.d - b.d).slice(0, 8).map(({ x }) => view(x)) } });
});
router.get("/india/places/areas", (req, res) => {
  const c = req.query.city ? findCity(String(req.query.city), String(req.query.state || "")) : null;
  res.json({ data: searchAreas(String(req.query.q || "").slice(0, 60), c, 10) });
});
router.get("/india/places/approvals", (req, res) => res.json({ data: approvalsFor(String(req.query.city || "").slice(0, 80), String(req.query.state || "").slice(0, 60)) }));

// City from the visitor's IP address, or from a point they shared. The address
// is looked up in a file on this server and is not stored.
router.get("/india/places/where", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const at = point(req.query);
  const c = at ? nearestCity(at.lat, at.lon) : bigCityNear(cityOfIp(clientIp(req)));
  res.json({ data: view(c) || null });
});

router.get("/india/nearby", (req, res) => {
  const at = point(req.query) || cityBySlug(req.query.city);
  if (!at) return res.status(400).json({ error: "Send a city or a point in India." });
  const radius = Math.min(Math.max(Number(req.query.km) || 0, 0), 500);
  res.json({ data: nearby({ lat: at.lat, lon: at.lon, radius, show: String(req.query.show || ""), limit: Math.min(Number(req.query.limit) || 12, 200) }) });
});

export default router;
