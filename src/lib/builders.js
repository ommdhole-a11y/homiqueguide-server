// Builder pages: homiqueguide.com/builders/<address>, in the builder's own
// name, logo and phone number. Projects are never copied: every live
// project whose builder name matches appears by itself.
import { nanoid } from "nanoid";
import db from "../db.js";
import { cleanString, normalizeEmail, normalizePhone } from "./validate.js";
import { placeSlug } from "./geo.js";

const parse = (s) => { try { return JSON.parse(s) || []; } catch { return []; } };
const norm = (s) => cleanString(s, 120).toLowerCase();

export const getBuilder = (id) => db.prepare("SELECT * FROM builders WHERE id = ?").get(String(id || ""));
// Addresses used before still open the page, because QR cards are printed.
const bySlug = (slug) => db.prepare("SELECT * FROM builders WHERE slug = ?").get(slug) || db.prepare("SELECT * FROM builders WHERE EXISTS (SELECT 1 FROM json_each(old_slugs) WHERE value = ?)").get(slug);
export const publicBuilder = (slug) => { const b = bySlug(String(slug || "").slice(0, 60)); return b?.active ? b : null; };

// Every name the projects may carry: "Godrej Properties", "Godrej Properties Ltd".
const namesOf = (b) => [...new Set([b.name, ...parse(b.match_names)].map(norm).filter(Boolean))];
export function builderProjects(b) {
  const names = namesOf(b);
  return db.prepare(`SELECT * FROM properties WHERE region = 'India' AND purpose = 'project' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL
    AND LOWER(TRIM(builder_name)) IN (${names.map(() => "?").join(",")}) ORDER BY featured_until > datetime('now') DESC, updated_at DESC LIMIT 60`).all(...names);
}

export function mapBuilder(b, { staff = false } = {}) {
  return {
    slug: b.slug, name: b.name, logoUrl: b.logo_url, coverUrl: b.cover_url, tagline: b.tagline, about: b.about,
    phone: b.phone, whatsapp: b.whatsapp, email: b.email, website: b.website, address: b.address, city: b.city, hours: b.hours,
    since: b.since, delivered: b.delivered, reraNumber: b.rera_number, highlights: parse(b.highlights), updatedAt: b.updated_at,
    ...(staff ? { id: b.id, active: Boolean(b.active), agreed: Boolean(b.agreed_at), agreedAt: b.agreed_at, agreedNote: b.agreed_note, matchNames: parse(b.match_names), userEmail: db.prepare("SELECT email FROM users WHERE id = ?").get(b.user_id)?.email || "" } : {}),
  };
}

const isImage = (v) => !v || /^(\/uploads\/[A-Za-z0-9_./-]+\.webp|https:\/\/\S+)$/.test(v);
const lines = (v, max, n) => (Array.isArray(v) ? v : []).map((x) => cleanString(x, max)).filter(Boolean).slice(0, n);
const year = () => new Date().getFullYear();

// Checks what staff typed. Returns { fields } with messages, or { row }.
export function readBuilder(b, old) {
  const f = {};
  const text = (k, n) => cleanString(b[k], n);
  const row = {
    name: text("name", 80), slug: placeSlug(text("slug", 60) || text("name", 60)), logo_url: text("logoUrl", 500), cover_url: text("coverUrl", 500),
    tagline: text("tagline", 140), about: String(b.about ?? "").trim().slice(0, 3000),
    phone: "", whatsapp: "", email: "", website: text("website", 200), address: text("address", 300), city: text("city", 80), hours: text("hours", 80),
    since: null, delivered: text("delivered", 60), rera_number: text("reraNumber", 200), highlights: JSON.stringify(lines(b.highlights, 120, 6)),
    match_names: JSON.stringify(lines(b.matchNames, 120, 10)), user_id: null, active: b.active ? 1 : 0, agreed_note: text("agreedNote", 200),
  };
  if (row.name.length < 2) f.name = "Enter the builder's name.";
  if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(row.slug)) f.slug = "Use 2 to 50 small letters, numbers or dashes.";
  else if (![undefined, old?.id].includes(bySlug(row.slug)?.id)) f.slug = "Another builder page has this address.";
  if (!isImage(row.logo_url)) f.logoUrl = "Upload the logo again.";
  if (!isImage(row.cover_url)) f.coverUrl = "Upload the photo again.";
  for (const k of ["phone", "whatsapp"]) if (text(k, 30) && !(row[k] = normalizePhone(b[k]) || "")) f[k] = "Enter a valid mobile or office number.";
  if (text("email", 254) && !(row.email = normalizeEmail(b.email) || "")) f.email = "Enter a valid email address.";
  if (row.website && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(row.website)) f.website = "Start with https://";
  if (b.since) { row.since = Number(b.since); if (!Number.isInteger(row.since) || row.since < 1850 || row.since > year()) f.since = `Enter a year from 1850 to ${year()}.`; }
  if (text("userEmail", 254)) {
    row.user_id = db.prepare("SELECT id FROM users WHERE email = ? AND deleted_at IS NULL").get(text("userEmail", 254).toLowerCase())?.id || null;
    if (!row.user_id) f.userEmail = "No member has this email.";
  }
  if (old) row.old_slugs = JSON.stringify([...new Set([...parse(old.old_slugs), old.slug])].filter((s) => s !== row.slug));
  // A page in someone's name, with their logo, goes live only with their permission.
  row.agreed_at = b.agreed ? old?.agreed_at || new Date().toISOString() : null;
  if (row.active && !row.agreed_at) f.agreed = "Tick this once the builder has agreed. Until then keep the page hidden.";
  if (row.active && !row.phone) f.phone = f.phone || "The page needs the builder's number.";
  return Object.keys(f).length ? { fields: f } : { row };
}
export function saveBuilder(row, id = nanoid()) {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO builders (id, ${keys.join(", ")}) VALUES (@id, ${keys.map((k) => `@${k}`).join(", ")})
    ON CONFLICT(id) DO UPDATE SET ${keys.map((k) => `${k} = @${k}`).join(", ")}, updated_at = datetime('now')`).run({ id, ...row });
  return getBuilder(id);
}

// Names on projects that have no page yet, most projects first.
export function namesWithoutPage() {
  const have = new Set(db.prepare("SELECT * FROM builders").all().flatMap(namesOf));
  return db.prepare(`SELECT TRIM(builder_name) AS name, COUNT(*) AS projects, MAX(city) AS city FROM properties
    WHERE region = 'India' AND purpose = 'project' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL AND TRIM(builder_name) <> ''
    GROUP BY LOWER(TRIM(builder_name)) ORDER BY projects DESC, name`).all().filter((x) => !have.has(norm(x.name)));
}
// The live builder page a project belongs to. A project posted by a member stays
// with that member unless the builder page is linked to them.
export function builderOf(p) {
  const n = p.purpose === "project" && p.region === "India" ? norm(p.builder_name) : "";
  if (!n) return null;
  return db.prepare("SELECT * FROM builders WHERE active = 1").all().find((b) => namesOf(b).includes(n)) || null;
}
export const builderContact = (p) => (p.owner_user_id || p.organization_id ? null : builderOf(p));
// What a builder sees about their own live page in the dashboard.
export function ownBuilderPage(userId) {
  const b = db.prepare("SELECT * FROM builders WHERE user_id = ? AND active = 1 ORDER BY updated_at DESC").get(userId);
  return b ? { slug: b.slug, name: b.name, updatedAt: b.updated_at, projects: builderProjects(b).length } : null;
}
