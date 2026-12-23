// Builds the India place data in src/geo from open data. Run it again to refresh:
//   node scripts/build-geo.mjs <folder with cities5000.txt, admin1CodesASCII.txt, IN.txt, in.csv>
// Sources: GeoNames cities + postal codes (CC BY 4.0), DB-IP Lite city (CC BY 4.0,
// only the ",IN," lines, saved as in.csv). Credits are shown on /sitemap.
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";

const src = process.argv[2];
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "geo");
const read = (f) => fs.readFileSync(path.join(src, f), "utf8").split("\n").filter(Boolean);
const plain = (s) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
const slug = (s) => plain(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const km = (a, b, c, d) => {
  const R = Math.PI / 180;
  const h = Math.sin(((c - a) * R) / 2) ** 2 + Math.cos(a * R) * Math.cos(c * R) * Math.sin(((d - b) * R) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const r4 = (n) => Math.round(n * 1e4) / 1e4;

// The names people search for, with the other common spellings.
const RENAME = { Bengaluru: "Bangalore", Gurgaon: "Gurugram", Mysore: "Mysuru", Cochin: "Kochi", Ernakulam: "Kochi", Trivandrum: "Thiruvananthapuram", Allahabad: "Prayagraj", Pondicherry: "Puducherry", Mangalore: "Mangaluru", Belgaum: "Belagavi", Hubli: "Hubballi", Trichy: "Tiruchirappalli", Calicut: "Kozhikode", Vizag: "Visakhapatnam", Baroda: "Vadodara", "Greater Noida": "Greater Noida", Aurangabad: "Aurangabad", Quilon: "Kollam", Trichur: "Thrissur", Shimoga: "Shivamogga", Gulbarga: "Kalaburagi", Bijapur: "Vijayapura", Bellary: "Ballari", Panjim: "Panaji", Bhubaneshwar: "Bhubaneswar", "Nani Daman": "Daman" };
const ALIAS = {
  Bangalore: ["Bengaluru"], Gurugram: ["Gurgaon"], Mumbai: ["Bombay"], Kolkata: ["Calcutta"], Chennai: ["Madras"], Delhi: ["New Delhi", "NCR"], Mysuru: ["Mysore"], Kochi: ["Cochin", "Ernakulam"],
  Thiruvananthapuram: ["Trivandrum"], Prayagraj: ["Allahabad"], Puducherry: ["Pondicherry"], Mangaluru: ["Mangalore"], Belagavi: ["Belgaum"], Hubballi: ["Hubli"], Tiruchirappalli: ["Trichy"], Kozhikode: ["Calicut"],
  Visakhapatnam: ["Vizag"], Vadodara: ["Baroda"], Varanasi: ["Banaras", "Kashi"], Thane: ["Thana"], Nashik: ["Nasik"], Guwahati: ["Gauhati"], Thrissur: ["Trichur"], Shivamogga: ["Shimoga"], Kalaburagi: ["Gulbarga"], Vijayapura: ["Bijapur"], Ballari: ["Bellary"], Ahilyanagar: ["Ahmednagar"], Bhubaneswar: ["Bhubaneshwar"], Panaji: ["Panjim", "Goa"],
};
const FORCE_ALIAS = { Aurangabad: ["Chhatrapati Sambhajinagar", "Sambhajinagar"] };

const states = Object.fromEntries(read("admin1CodesASCII.txt").filter((l) => l.startsWith("IN.")).map((l) => { const [c, n] = l.split("\t"); return [c.slice(3), n]; }));
let cities = read("cities5000.txt").map((l) => l.split("\t")).filter((c) => c[8] === "IN" && !["PPLX", "PPLQ", "PPLL"].includes(c[7]) && (Number(c[14]) >= 15000 || /^PPLA|PPLC/.test(c[7])))
  .map((c) => ({ name: RENAME[plain(c[2])] || plain(c[2] || c[1]), state: states[c[10]] || "", lat: r4(Number(c[4])), lon: r4(Number(c[5])), pop: Number(c[14]) }))
  .filter((c) => c.name && c.state && c.name !== "New Delhi").sort((a, b) => b.pop - a.pop);
// The same town twice in the source: keep the bigger one.
cities = cities.filter((c, i) => !cities.slice(0, i).some((o) => o.name === c.name && o.state === c.state && km(o.lat, o.lon, c.lat, c.lon) < 60));
// Parts of a bigger city that the source lists as towns of their own.
const PART = ["Rasapudipalem", "Gundupalaiyam", "Pimpri", "Dadar"];
cities = cities.filter((c) => !PART.includes(c.name));
if (!cities.some((c) => c.name === "Navi Mumbai")) cities.push({ name: "Navi Mumbai", state: "Maharashtra", lat: 19.033, lon: 73.0297, pop: 1120547 });
cities.sort((a, b) => b.pop - a.pop);
const used = new Set();
for (const c of cities) {
  let s = slug(c.name);
  if (used.has(s)) s = `${s}-${slug(c.state)}`;
  let n = 2;
  while (used.has(s)) s = `${slug(c.name)}-${slug(c.state)}-${n++}`;
  used.add(s);
  c.slug = s;
}
for (const list of [ALIAS, FORCE_ALIAS]) for (const [name, alt] of Object.entries(list)) { const c = cities.find((x) => x.name === name); if (c) c.alt = [...new Set([...(c.alt || []), ...alt])]; else console.log("no city for alias", name); }
const missing = ["Mumbai", "Delhi", "Bangalore", "Pune", "Hyderabad", "Chennai", "Kolkata", "Nagpur", "Ahmedabad", "Coimbatore", "Noida", "Gurugram", "Thane", "Navi Mumbai", "Greater Noida", "Ghaziabad", "Mohali", "Panaji", "Prayagraj"].filter((n) => !cities.some((c) => c.name === n));
console.log("cities", cities.length, "missing", missing);
fs.writeFileSync(path.join(out, "cities.json"), `[\n${cities.map((c) => JSON.stringify([c.slug, c.name, c.state, c.lat, c.lon, c.pop, ...(c.alt ? [c.alt] : [])])).join(",\n")}\n]\n`);

// Areas by post office, with PIN code and position.
const seen = new Set();
const places = read("IN.txt").map((l) => l.split("\t")).map((p) => [plain(p[2]).replace(/\s+(S\.?O|B\.?O|H\.?O)$/i, ""), plain(p[5]), p[3].replace("&", "and"), p[1], r4(Number(p[9])), r4(Number(p[10]))])
  .filter((p) => p[0] && p[4] && p[5] && !seen.has(`${p[0]}|${p[3]}`) && seen.add(`${p[0]}|${p[3]}`));
fs.writeFileSync(path.join(out, "places.tsv.gz"), zlib.gzipSync(places.map((p) => p.join("\t")).join("\n"), { level: 9 }));
console.log("places", places.length);

// IPv4 ranges -> city index (start u32, end u32, city u16).
const num = (ip) => ip.split(".").reduce((t, x) => t * 256 + Number(x), 0);
const byName = new Map();
cities.forEach((c, i) => { for (const n of [c.name, ...(c.alt || [])]) if (!byName.has(slug(n))) byName.set(slug(n), i); });
const memo = new Map();
function cityOf(label, lat, lon) {
  const k = `${label}|${lat}|${lon}`;
  if (memo.has(k)) return memo.get(k);
  const named = byName.get(slug(label.replace(/\(.*\)/, "")));
  let hit = named != null && km(cities[named].lat, cities[named].lon, lat, lon) < 60 ? named : -1;
  if (hit < 0) {
    let best = 1e9;
    cities.forEach((c, i) => { const d = km(c.lat, c.lon, lat, lon); const cost = d + (c.pop > 3e5 ? 0 : c.pop > 1e5 ? 8 : 25); if (d < 45 && cost < best) { best = cost; hit = i; } });
  }
  memo.set(k, hit);
  return hit;
}
const ranges = [];
for (const l of read("in.csv")) {
  if (l.includes(":")) continue;
  const m = /^([\d.]+),([\d.]+),AS,IN,(?:"[^"]*"|[^,]*),("[^"]*"|[^,]*),(-?[\d.]+),(-?[\d.]+)/.exec(l);
  if (!m) continue;
  const c = cityOf(m[3].replace(/"/g, ""), Number(m[4]), Number(m[5]));
  if (c < 0) continue;
  const s = num(m[1]); const e = num(m[2]);
  const last = ranges[ranges.length - 1];
  if (last && last[2] === c && last[1] + 1 === s) last[1] = e; else ranges.push([s, e, c]);
}
const buf = Buffer.alloc(ranges.length * 10);
ranges.forEach(([s, e, c], i) => { buf.writeUInt32BE(s, i * 10); buf.writeUInt32BE(e, i * 10 + 4); buf.writeUInt16BE(c, i * 10 + 8); });
fs.writeFileSync(path.join(out, "ip4.bin.gz"), zlib.gzipSync(buf, { level: 9 }));
console.log("ranges", ranges.length);
