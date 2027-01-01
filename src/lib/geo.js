// Places in India: cities, areas with PIN codes, and a rough city for an IP
// address. Data files are built by scripts/build-geo.mjs from GeoNames and
// DB-IP Lite (both CC BY 4.0). Nothing here calls an outside service.
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "geo");
export const placeSlug = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
export const km = (a, b, c, d) => {
  const R = Math.PI / 180;
  const h = Math.sin(((c - a) * R) / 2) ** 2 + Math.cos(a * R) * Math.cos(c * R) * Math.sin(((d - b) * R) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

export const CITIES = JSON.parse(fs.readFileSync(path.join(dir, "cities.json"), "utf8")).map(([slug, name, state, lat, lon, pop, alt = []]) => ({ slug, name, state, lat, lon, pop, alt }));
const bySlug = new Map(CITIES.map((c) => [c.slug, c]));
const byName = new Map();
const byStateName = new Map();
for (const c of CITIES) {
  const st = placeSlug(c.state);
  for (const n of [c.name, ...c.alt].map(placeSlug)) {
    if (!byName.has(n)) byName.set(n, c);
    if (!byStateName.has(`${st}|${n}`)) byStateName.set(`${st}|${n}`, c);
  }
}

export const cityBySlug = (slug) => bySlug.get(String(slug || "").toLowerCase()) || null;
// "Bengaluru", "nagpur", "Delhi NCR"… With a state, a same-named town elsewhere is not picked.
export function findCity(name, state = "") {
  const s = placeSlug(name).replace(/-(city|ncr)$/, "");
  if (!s) return null;
  if (state) {
    const hit = byStateName.get(`${placeSlug(state)}|${s}`);
    if (hit) return hit;
  }
  return byName.get(s) || bySlug.get(s) || null;
}
export const STATES = [...new Set(CITIES.map((c) => c.state))].sort();

export function searchCities(q, limit = 12) {
  const s = placeSlug(q);
  if (!s) return CITIES.slice(0, limit);
  const score = (c) => {
    const names = [c.name, ...c.alt].map(placeSlug);
    return names.includes(s) ? 0 : names.some((n) => n.startsWith(s)) ? 1 : names.some((n) => n.includes(`-${s}`)) ? 2 : placeSlug(c.state).startsWith(s) ? 3 : 9;
  };
  return CITIES.map((c) => [score(c), c]).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0] || b[1].pop - a[1].pop).slice(0, limit).map(([, c]) => c);
}

// Bigger cities win a close call: a flat at the edge of Nagpur belongs to Nagpur.
export function nearestCity(lat, lon, max = 80) {
  let hit = null;
  let best = Infinity;
  for (const c of CITIES) {
    const d = km(lat, lon, c.lat, c.lon);
    if (d > max) continue;
    const cost = d + (c.pop > 1e6 ? 0 : c.pop > 3e5 ? 6 : c.pop > 1e5 ? 12 : 20);
    if (cost < best) (best = cost), (hit = c);
  }
  return hit;
}

// An IP address places people in the wrong small town easily, so a small town
// becomes the closest big city around it. A shared location stays exact.
export function bigCityNear(c, max = 120) {
  if (!c || c.pop >= 3e5) return c;
  let hit = c;
  let best = max;
  for (const x of CITIES) {
    const d = x.pop >= 3e5 ? km(c.lat, c.lon, x.lat, x.lon) : Infinity;
    if (d < best) (best = d), (hit = x);
  }
  return hit;
}

// ------------------------------------------------ areas and PIN codes

let lines = null;
const places = () => (lines ||= zlib.gunzipSync(fs.readFileSync(path.join(dir, "places.tsv.gz"))).toString("utf8").split("\n"));
const parse = (l) => {
  const [name, district, state, pincode, lat, lon] = l.split("\t");
  return { name, district, state, pincode, lat: Number(lat), lon: Number(lon) };
};
const norm = (s) => placeSlug(s).replace(/-/g, "");

// Lines by area name and by PIN code. Made once: reading every post office again
// for each new area held up all other requests for 20 seconds after a restart.
let index = null;
function indexed() {
  if (index) return index;
  index = { name: new Map(), pin: new Map() };
  for (const l of places()) {
    const n = norm(l.slice(0, l.indexOf("\t")));
    const same = index.name.get(n);
    if (same) same.push(l);
    else index.name.set(n, [l]);
    const pin = l.split("\t")[3];
    if (pin && !index.pin.has(pin)) index.pin.set(pin, l);
  }
  return index;
}
const named = (n) => indexed().name.get(n) || [];

// Areas whose name or PIN code starts with the text, close to the city first.
export function searchAreas(q, city = null, limit = 10) {
  const s = norm(q);
  if (s.length < 2) return [];
  const pin = /^\d{2,6}$/.test(s);
  const first = String(q).trim()[0].toLowerCase();
  const out = [];
  for (const l of places()) {
    if (!pin && !l.toLowerCase().includes(first)) continue;
    const p = parse(l);
    const n = norm(p.name);
    const rank = pin ? (p.pincode.startsWith(s) ? 0 : 9) : n === s ? 0 : n.startsWith(s) ? 1 : n.includes(s) ? 2 : 9;
    if (rank === 9) continue;
    const d = city ? km(city.lat, city.lon, p.lat, p.lon) : 0;
    if (city && d > 60) continue;
    out.push({ ...p, rank, d });
  }
  return out.sort((a, b) => a.rank - b.rank || a.d - b.d).slice(0, limit).map(({ rank, d, ...p }) => p);
}

// Where a listing roughly is when the lister gave no map point: its area, then
// its PIN code, then the middle of the city. approx is true for all of these.
const memo = new Map();
// A town too small for the city list is found among the post offices.
const towns = new Map();
export function placeOf(name, state = "") {
  const c = findCity(name, state);
  if (c || norm(name).length < 3) return c;
  const key = `${placeSlug(name)}|${placeSlug(state)}`;
  if (!towns.has(key)) {
    if (towns.size > 5000) towns.clear();
    const l = named(norm(name)).find((x) => (!state || placeSlug(parse(x).state) === placeSlug(state)));
    const p = l && parse(l);
    towns.set(key, p ? { slug: "", name: p.name, state: p.state, lat: p.lat, lon: p.lon, pop: 0, alt: [] } : null);
  }
  return towns.get(key);
}

export function locate({ city, state, locality, pincode }) {
  const key = [city, state, locality, pincode].map((x) => placeSlug(x)).join("|");
  if (memo.has(key)) return memo.get(key);
  const c = placeOf(city, state);
  let hit = null;
  const wanted = norm(locality);
  if (wanted.length > 2 && c) {
    let best = 45;
    for (const l of named(wanted)) {
      const p = parse(l);
      const d = km(c.lat, c.lon, p.lat, p.lon);
      if (d < best) (best = d), (hit = { lat: p.lat, lon: p.lon, level: "area" });
    }
  }
  if (!hit && /^\d{6}$/.test(pincode || "")) {
    const l = indexed().pin.get(pincode);
    if (l) { const p = parse(l); if (!c || km(c.lat, c.lon, p.lat, p.lon) < 80) hit = { lat: p.lat, lon: p.lon, level: "pincode" }; }
  }
  if (!hit && c) hit = { lat: c.lat, lon: c.lon, level: "city" };
  if (memo.size > 20_000) memo.clear();
  memo.set(key, hit);
  return hit;
}

// The point used on the map. A point outside India or far from the city it
// names is a slip, so the area is used instead.
export function pointOf(p) {
  const c = placeOf(p.city, p.state);
  const { latitude: lat, longitude: lon } = p;
  if (lat != null && lon != null && lat > 6 && lat < 38 && lon > 68 && lon < 98 && (!c || km(c.lat, c.lon, lat, lon) < 90)) return { lat, lon, approx: false };
  const g = locate(p);
  return g ? { lat: g.lat, lon: g.lon, approx: true } : null;
}

// ------------------------------------------------ city of a visitor

let ip4 = null;
const table = () => (ip4 ||= zlib.gunzipSync(fs.readFileSync(path.join(dir, "ip4.bin.gz"))));
export function cityOfIp(ip) {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ""));
  if (!m) return null;
  const n = m.slice(1).reduce((t, x) => t * 256 + Number(x), 0);
  const b = table();
  let lo = 0;
  let hi = b.length / 10 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (n < b.readUInt32BE(mid * 10)) hi = mid - 1;
    else if (n > b.readUInt32BE(mid * 10 + 4)) lo = mid + 1;
    else return CITIES[b.readUInt16BE(mid * 10 + 8)] || null;
  }
  return null;
}
