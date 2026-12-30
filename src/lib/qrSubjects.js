// What a QR card says for each public page: a builder, a broker or a property.
// Returns null when that page is not public, so no card is made for it.
import db from "../db.js";
import { builderOf, builderProjects, publicBuilder } from "./builders.js";
import { hasEntitlement } from "./plans.js";

const showPhone = (p) => (/^\+91\d{10}$/.test(p) ? `+91 ${p.slice(3, 8)} ${p.slice(8)}` : p);
const ROLE = { owner: "Property owner", agent: "Property broker", builder: "Builder and developer" };
const LIVE = "region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL";
const coverOf = (p) => p.cover_url || db.prepare("SELECT url FROM property_media WHERE property_id = ? AND kind = 'image' ORDER BY sort_order, created_at LIMIT 1").get(p.id)?.url;

const DEALER = "SELECT u.id, u.name, p.company_name, p.city, p.state, p.avatar_url, p.verified_at, p.page_slug FROM user_profiles p JOIN users u ON u.id = p.user_id WHERE p.page_on = 1 AND p.page_slug <> '' AND u.status = 'active' AND u.deleted_at IS NULL AND";
const allowed = (u) => (u && hasEntitlement(u.id, "landing_page") ? u : null);
// Addresses used before still open the page, because QR cards are printed.
export function dealerBySlug(value) {
  const slug = String(value || "").slice(0, 60);
  return allowed(db.prepare(`${DEALER} p.page_slug = ?`).get(slug) || db.prepare(`${DEALER} EXISTS (SELECT 1 FROM json_each(p.old_page_slugs) WHERE value = ?)`).get(slug));
}
export const dealerListings = (id) => db.prepare("SELECT * FROM properties WHERE region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL AND (owner_user_id = @id OR created_by = @id) ORDER BY updated_at DESC LIMIT 60").all({ id });

// Everyone whose listing this is, with everything they have live. "page" is set
// when they have their own builder or broker page.
export function listerOf(p) {
  if (!p.owner_user_id && !p.organization_id) {
    const b = builderOf(p);
    if (b) return { page: ["builders", b.slug] };
    const listings = db.prepare(`SELECT * FROM properties WHERE ${LIVE} AND owner_user_id IS NULL AND organization_id IS NULL ORDER BY city = ? DESC, updated_at DESC LIMIT 60`).all(p.city);
    return { name: "HomiqueGuide", role: "admin", city: "", photoUrl: "", verified: false, listings };
  }
  const u = db.prepare("SELECT u.id, u.name, f.company_name, f.avatar_url, f.verified_at, f.page_slug, f.page_on FROM users u LEFT JOIN user_profiles f ON f.user_id = u.id WHERE u.id = ? AND u.status = 'active' AND u.deleted_at IS NULL").get(p.owner_user_id || p.created_by);
  if (!u) return null;
  const org = p.organization_id ? db.prepare("SELECT name, logo_url FROM organizations WHERE id = ?").get(p.organization_id) : null;
  if (!org) {
    const b = db.prepare("SELECT slug FROM builders WHERE user_id = ? AND active = 1 ORDER BY updated_at DESC").get(u.id);
    if (b) return { page: ["builders", b.slug] };
    if (u.page_on && u.page_slug && dealerBySlug(u.page_slug)) return { page: ["dealers", u.page_slug] };
  }
  const listings = org ? db.prepare(`SELECT * FROM properties WHERE ${LIVE} AND organization_id = ? ORDER BY updated_at DESC LIMIT 60`).all(p.organization_id)
    : db.prepare(`SELECT * FROM properties WHERE ${LIVE} AND owner_user_id = ? AND organization_id IS NULL ORDER BY updated_at DESC LIMIT 60`).all(u.id);
  const cities = [...new Set(listings.map((x) => x.city).filter(Boolean))];
  // A private person shows the first name only, as on the property page.
  return { name: org?.name || u.company_name || u.name.split(/\s+/)[0], role: p.listed_by || "owner", city: cities.length === 1 ? cities[0] : "", photoUrl: (org ? org.logo_url : u.avatar_url) || "", verified: Boolean(!org && u.verified_at), listings };
}
// What a scanned card opens. It keeps working after that property is sold.
export function listedBy(id) {
  const p = db.prepare("SELECT * FROM properties WHERE id = ? AND region = 'India' AND approved_at IS NOT NULL").get(String(id || "").slice(0, 40))
    || db.prepare(`SELECT * FROM properties WHERE id = ? AND ${LIVE}`).get(String(id || "").slice(0, 40));
  const who = p && listerOf(p);
  if (!who || who.page) return who ? { path: `/${who.page[0]}/${who.page[1]}` } : null;
  return { ...who, listings: [...who.listings.filter((x) => x.id === p.id), ...who.listings.filter((x) => x.id !== p.id)] };
}

const SUBJECT = {
  builders(slug) {
    const b = publicBuilder(slug);
    return b && { slug: b.slug, title: b.name, sub: b.tagline, image: b.logo_url, scan: "Scan to see our projects, prices and photos", big: showPhone(b.phone), lines: [b.address], small: b.rera_number && `RERA ${b.rera_number}` };
  },
  dealers(slug) {
    const u = dealerBySlug(slug);
    return u && { slug: u.page_slug, title: u.company_name || u.name, sub: u.company_name ? u.name : "", image: u.avatar_url, scan: "Scan to see all our listings, prices and photos", big: u.city ? `Property in ${u.city}` : "Property listings", lines: [] };
  },
  // The card of a listing opens everything its lister has, never one property.
  properties(slug) {
    const p = db.prepare(`SELECT * FROM properties WHERE slug = ? AND ${LIVE}`).get(String(slug || ""));
    const who = p && listerOf(p);
    if (!who) return null;
    if (who.page) return qrSubject(...who.page);
    const photos = [p, ...who.listings.filter((x) => x.id !== p.id)].map(coverOf).filter(Boolean).slice(0, 3);
    return { slug: p.slug, title: who.name, sub: [ROLE[who.role], who.city].filter(Boolean).join(" in "), photos, scan: "Scan to see all our properties", big: "Prices, photos and details", lines: [], path: `/listed-by/${p.id}`, print: "homiqueguide.com" };
  },
};
export function qrSubject(type, slug) {
  const s = SUBJECT[type]?.(slug);
  return s ? { path: `/${type}/${s.slug}`, ...s } : null;
}

// The page a member can hand out from the dashboard: their builder page, their
// broker page, or else all their live listings.
export function ownPage(userId) {
  const b = db.prepare("SELECT slug, name, updated_at FROM builders WHERE user_id = ? AND active = 1 ORDER BY updated_at DESC").get(userId);
  if (b) return { type: "builders", slug: b.slug, path: `/builders/${b.slug}`, name: b.name, stamp: b.updated_at, count: builderProjects(publicBuilder(b.slug)).length };
  const u = allowed(db.prepare(`${DEALER} u.id = ?`).get(userId));
  if (u) return { type: "dealers", slug: u.page_slug, path: `/dealers/${u.page_slug}`, name: u.company_name || u.name, stamp: "", count: dealerListings(u.id).length };
  const p = db.prepare(`SELECT * FROM properties WHERE ${LIVE} AND owner_user_id = ? ORDER BY organization_id IS NULL DESC, updated_at DESC`).get(userId);
  const who = p && listerOf(p);
  return who?.listings ? { type: "properties", slug: p.slug, path: `/listed-by/${p.id}`, name: who.name, stamp: p.updated_at, count: who.listings.length } : null;
}
