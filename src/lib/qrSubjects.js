// What a QR card says for each public page: a builder, a broker or a property.
// Returns null when that page is not public, so no card is made for it.
import db from "../db.js";
import { builderProjects, publicBuilder } from "./builders.js";
import { hasEntitlement } from "./plans.js";

const showPhone = (p) => (/^\+91\d{10}$/.test(p) ? `+91 ${p.slice(3, 8)} ${p.slice(8)}` : p);
const DEAL = { sale: "For sale", rent: "For rent", project: "New project" };

const DEALER = "SELECT u.id, u.name, p.company_name, p.city, p.state, p.avatar_url, p.verified_at, p.page_slug FROM user_profiles p JOIN users u ON u.id = p.user_id WHERE p.page_on = 1 AND p.page_slug <> '' AND u.status = 'active' AND u.deleted_at IS NULL AND";
const allowed = (u) => (u && hasEntitlement(u.id, "landing_page") ? u : null);
// Addresses used before still open the page, because QR cards are printed.
export function dealerBySlug(value) {
  const slug = String(value || "").slice(0, 60);
  return allowed(db.prepare(`${DEALER} p.page_slug = ?`).get(slug) || db.prepare(`${DEALER} EXISTS (SELECT 1 FROM json_each(p.old_page_slugs) WHERE value = ?)`).get(slug));
}
export const dealerListings = (id) => db.prepare("SELECT * FROM properties WHERE region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL AND (owner_user_id = @id OR created_by = @id) ORDER BY updated_at DESC LIMIT 60").all({ id });

const SUBJECT = {
  builders(slug) {
    const b = publicBuilder(slug);
    return b && { slug: b.slug, title: b.name, sub: b.tagline, image: b.logo_url, scan: "Scan to see our projects, prices and photos", big: showPhone(b.phone), lines: [b.address], small: b.rera_number && `RERA ${b.rera_number}` };
  },
  dealers(slug) {
    const u = dealerBySlug(slug);
    return u && { slug: u.page_slug, title: u.company_name || u.name, sub: u.company_name ? u.name : "", image: u.avatar_url, scan: "Scan to see all our listings, prices and photos", big: u.city ? `Property in ${u.city}` : "Property listings", lines: [] };
  },
  // The lister's number is never public, so it is not on the card.
  properties(slug) {
    const p = db.prepare("SELECT * FROM properties WHERE region = 'India' AND slug = ? AND status = 'Active' AND paused = 0 AND deleted_at IS NULL").get(String(slug || ""));
    const photo = p && (p.cover_url || db.prepare("SELECT url FROM property_media WHERE property_id = ? AND kind = 'image' ORDER BY sort_order, created_at LIMIT 1").get(p.id)?.url);
    return p && { slug: p.slug, title: p.title, sub: [p.locality, p.city].filter(Boolean).join(", "), photo, scan: "Scan to see photos, price and details", big: DEAL[p.purpose] || "Property", lines: [], small: p.rera_number && `RERA ${p.rera_number}` };
  },
};
export function qrSubject(type, slug) {
  const s = SUBJECT[type]?.(slug);
  return s ? { ...s, path: `/${type}/${s.slug}` } : null;
}

// The page a member can hand out from the dashboard: as a builder, else as a broker.
export function ownPage(userId) {
  const b = db.prepare("SELECT slug, name, updated_at FROM builders WHERE user_id = ? AND active = 1 ORDER BY updated_at DESC").get(userId);
  if (b) return { type: "builders", slug: b.slug, name: b.name, stamp: b.updated_at, count: builderProjects(publicBuilder(b.slug)).length };
  const u = allowed(db.prepare(`${DEALER} u.id = ?`).get(userId));
  return u ? { type: "dealers", slug: u.page_slug, name: u.company_name || u.name, stamp: "", count: dealerListings(u.id).length } : null;
}
