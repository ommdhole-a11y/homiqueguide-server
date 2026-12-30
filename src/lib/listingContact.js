// Who a buyer reaches when they tap Call or WhatsApp on a listing.
//
// Order: the number set on the listing, then the lister's account phone (for a
// company listing, the member who created it), then the site's own number for
// listings HomiqueGuide posted itself. Numbers leave the server only through
// POST /api/public/:region/properties/:slug/contact, which records a lead.
import { builderContact } from "./builders.js";
import db from "../db.js";

const userRow = (id) => (id ? db.prepare("SELECT name, phone FROM users WHERE id = ?").get(id) : null);

export function listingContact(p) {
  // A project of a builder with a live page shows the builder, not us.
  const b = builderContact(p);
  if (b) return { name: b.name, phone: b.phone, whatsapp: b.whatsapp || b.phone };
  const lister = userRow(p.owner_user_id) || (p.organization_id ? userRow(p.created_by) : null);
  const org = p.organization_id ? db.prepare("SELECT name FROM organizations WHERE id = ?").get(p.organization_id) : null;
  const site = db.prepare("SELECT site_name, phone FROM settings WHERE region = ?").get(p.region) || {};
  const phone = p.contact_phone || lister?.phone || (!p.owner_user_id && !p.organization_id ? site.phone : "") || "";
  const name = p.contact_name || org?.name || lister?.name || (!p.owner_user_id && !p.organization_id ? site.site_name : "") || "";
  return { name, phone, whatsapp: p.whatsapp_phone || phone };
}

// Company logo, or the lister's own photo.
export function listerPhoto(p) {
  if (p.organization_id) return db.prepare("SELECT logo_url FROM organizations WHERE id = ?").get(p.organization_id)?.logo_url || "";
  if (!p.owner_user_id) return builderContact(p)?.logo_url || "";
  return db.prepare("SELECT avatar_url FROM user_profiles WHERE user_id = ?").get(p.owner_user_id)?.avatar_url || "";
}

// First name only for the public page ("Posted by Rahul · Owner").
export function publicListerName(p, { name } = listingContact(p)) {
  if (!name) return "";
  if (p.contact_name || p.organization_id || (!p.owner_user_id && !p.organization_id)) return name;
  return name.split(/\s+/)[0];
}
