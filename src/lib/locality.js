// Locality reports: live listing numbers, what is nearby (OpenStreetMap) and a
// short summary. Nothing is said about water, power or flooding: there is no
// source for it.
import crypto from "crypto";
import db from "../db.js";
import { run } from "./ai/router.js";
import { sameCity } from "./queryParser.js";
import { seoSlug } from "./seo.js";
import { median, areaSqft, MIN_SAMPLES } from "./fairPrice.js";

export const INDEX_MIN = 5; // pages with fewer live listings are noindex
const LIVE = "status = 'Active' AND paused = 0 AND deleted_at IS NULL AND region = 'India' AND locality <> '' AND city <> ''";
const ORDER = "ORDER BY (featured_until IS NOT NULL AND featured_until > datetime('now')) DESC, trust_score DESC, updated_at DESC";
const UA = "HomiqueGuide/1.0 (+https://homiqueguide.com)";
const KINDS = {
  school: '["amenity"="school"]', hospital: '["amenity"~"^(hospital|clinic)$"]', metro: '["railway"="station"]', park: '["leisure"="park"]', market: '["shop"~"^(supermarket|mall)$"]', bank: '["amenity"="bank"]',
};

export function localities() {
  const map = new Map();
  for (const r of db.prepare(`SELECT city, locality, MAX(updated_at) u, COUNT(*) n FROM properties WHERE ${LIVE} GROUP BY city COLLATE NOCASE, locality COLLATE NOCASE`).all()) {
    const key = `${seoSlug(r.city)}/${seoSlug(r.locality)}`;
    const old = map.get(key);
    map.set(key, { city: old?.city || r.city, locality: old?.locality || r.locality, citySlug: seoSlug(r.city), slug: seoSlug(r.locality), listings: (old?.listings || 0) + r.n, updatedAt: r.u });
  }
  return [...map.values()].sort((a, b) => b.listings - a.listings);
}

// "2-bhk-flats-for-rent" pages: only combinations that really exist.
const comboOf = (p) => (p.category === "residential" && p.bhk > 0 && ["rent", "sale"].includes(p.purpose) ? `${p.bhk}-bhk-for-${p.purpose}` : null);
export function combos(rows) {
  const n = {};
  for (const p of rows) if (comboOf(p)) n[comboOf(p)] = (n[comboOf(p)] || 0) + 1;
  return Object.entries(n).map(([slug, listings]) => ({ slug, listings, label: slug.replace(/^(\d+)-bhk-for-(\w+)$/, (_, b, w) => `${b} BHK for ${w}`) }));
}

// Every locality with its combinations, from one read of the listings.
export function localitiesWithCombos() {
  const rows = new Map();
  for (const p of db.prepare(`SELECT city, locality, category, bhk, purpose FROM properties WHERE ${LIVE} ${ORDER}`).all()) {
    const key = `${seoSlug(p.city)}/${seoSlug(p.locality)}`;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(p);
  }
  return localities().map((l) => ({ ...l, combos: combos(rows.get(`${l.citySlug}/${l.slug}`) || []) }));
}

export function findLocality(citySlug, slug, combo = "") {
  const loc = localities().find((l) => l.citySlug === citySlug && l.slug === slug);
  if (!loc) return null;
  const all = db.prepare(`SELECT * FROM properties WHERE ${LIVE} ${ORDER}`).all()
    .filter((p) => seoSlug(p.city) === citySlug && seoSlug(p.locality) === slug);
  const rows = combo ? all.filter((p) => comboOf(p) === combo) : all;
  if (!rows.length) return null;
  const stat = (purpose) => {
    const v = rows.filter((p) => p.purpose === purpose && p.category !== "land" && p.price > 0);
    const psf = v.filter(areaSqft).map((p) => p.price / areaSqft(p));
    return { count: rows.filter((p) => p.purpose === purpose).length, medianPrice: v.length >= MIN_SAMPLES ? Math.round(median(v.map((p) => p.price))) : null, medianSqft: psf.length >= MIN_SAMPLES ? Math.round(median(psf)) : null };
  };
  const info = db.prepare("SELECT * FROM locality_info WHERE city = ? AND locality = ?").get(loc.city, loc.locality);
  return {
    ...loc, listings: rows.length, combo, combos: combos(all), rows, sale: stat("sale"), rent: stat("rent"),
    amenities: info?.amenities ? JSON.parse(info.amenities) : null, amenitiesAt: info?.amenities_at || null,
    summary: (!combo && info?.summary) || "", index: rows.length >= INDEX_MIN,
  };
}

const km = (a, b, c, d) => {
  const R = Math.PI / 180;
  const h = Math.sin(((c - a) * R) / 2) ** 2 + Math.cos(a * R) * Math.cos(c * R) * Math.sin(((d - b) * R) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

// Needs OVERPASS_URL. The main overpass-api.de server does not allow commercial
// sites, so there is no default: point this at a server whose terms allow it.
export async function refreshAmenities(max = 20) {
  const url = process.env.OVERPASS_URL;
  if (!url || /(^|\/\/|\.)overpass-api\.de/i.test(url)) return 0;
  let done = 0;
  for (const l of localities()) {
    if (done >= max) break;
    const old = db.prepare("SELECT * FROM locality_info WHERE city = ? AND locality = ? AND amenities_at > datetime('now','-30 days')").get(l.city, l.locality);
    if (old) continue;
    const pos = db.prepare(`SELECT AVG(latitude) a, AVG(longitude) b FROM properties WHERE ${LIVE} AND city = ? COLLATE NOCASE AND locality = ? COLLATE NOCASE AND latitude IS NOT NULL AND longitude IS NOT NULL`).get(l.city, l.locality);
    if (pos.a == null) continue;
    try {
      const q = `[out:json][timeout:25];(${Object.values(KINDS).map((k) => `nwr${k}(around:2000,${pos.a},${pos.b});`).join("")});out center tags 300;`;
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA }, body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(40_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const out = Object.fromEntries(Object.keys(KINDS).map((k) => [k, []]));
      for (const e of (await r.json()).elements || []) {
        const t = e.tags || {};
        const lat = e.lat ?? e.center?.lat;
        const lon = e.lon ?? e.center?.lon;
        if (!t.name || lat == null) continue;
        const kind = t.amenity === "school" ? "school" : /hospital|clinic/.test(t.amenity || "") ? "hospital" : t.railway === "station" ? "metro" : t.leisure === "park" ? "park" : t.amenity === "bank" ? "bank" : "market";
        out[kind].push({ name: String(t.name).slice(0, 80), km: Math.round(km(pos.a, pos.b, lat, lon) * 10) / 10 });
      }
      for (const k of Object.keys(out)) out[k] = out[k].sort((a, b) => a.km - b.km).filter((x, i, a) => a.findIndex((y) => y.name === x.name) === i).slice(0, 8);
      db.prepare(
        `INSERT INTO locality_info (city, locality, latitude, longitude, amenities, amenities_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(city, locality) DO UPDATE SET latitude = excluded.latitude, longitude = excluded.longitude, amenities = excluded.amenities, amenities_at = excluded.amenities_at`
      ).run(l.city, l.locality, pos.a, pos.b, JSON.stringify(out));
      done++;
    } catch (e) {
      console.error("Locality data failed:", e.message);
      break; // the server is busy: try again tomorrow
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return done;
}

export async function refreshSummaries(max = 10) {
  let done = 0;
  for (const l of localities().filter((x) => x.listings >= INDEX_MIN)) {
    if (done >= max) break;
    const d = findLocality(l.citySlug, l.slug);
    const facts = { place: `${l.locality}, ${l.city}`, homesForSale: d.sale.count, homesForRent: d.rent.count, medianSalePerSqft: d.sale.medianSqft, medianMonthlyRent: d.rent.medianPrice, nearby: d.amenities ? Object.fromEntries(Object.entries(d.amenities).map(([k, v]) => [k, v.slice(0, 3)])) : null };
    const key = crypto.createHash("sha1").update(JSON.stringify(facts)).digest("hex");
    const old = db.prepare("SELECT summary_key FROM locality_info WHERE city = ? AND locality = ?").get(l.city, l.locality);
    if (old?.summary_key === key) continue;
    const r = await run("locality", [
      { role: "system", content: "Write about 100 words in plain English on a locality for home seekers, using only the facts given as JSON. Do not add facts. Say nothing about water, electricity, flooding, safety or future prices. No headings." },
      { role: "user", content: JSON.stringify(facts) },
    ]);
    if (!r) break;
    db.prepare("INSERT INTO locality_info (city, locality, summary, summary_key) VALUES (?, ?, ?, ?) ON CONFLICT(city, locality) DO UPDATE SET summary = excluded.summary, summary_key = excluded.summary_key").run(l.city, l.locality, r.text.slice(0, 1500), key);
    done++;
  }
  return done;
}
