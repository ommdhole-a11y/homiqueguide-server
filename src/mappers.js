import db from "./db.js";
import { imageAlt } from "./lib/seo.js";
import { readApprovals, reraName } from "./lib/approvals.js";
import { findCity, pointOf } from "./lib/geo.js";
import { builderContact } from "./lib/builders.js";
import { listerPhoto, listingContact, publicListerName } from "./lib/listingContact.js";

const mediaOf = (ids) =>
  db.prepare(`SELECT property_id, kind, url, caption FROM property_media WHERE property_id IN (${ids.map(() => "?").join(",")}) ORDER BY sort_order, created_at`).all(...ids);

// A list of listings: their photos are read together, not one query per listing.
export function mapProperties(rows) {
  const byId = new Map(rows.map((r) => [r.id, []]));
  const ids = [...byId.keys()];
  for (let i = 0; i < ids.length; i += 500) for (const m of mediaOf(ids.slice(i, i + 500))) byId.get(m.property_id).push(m);
  return rows.map((r) => mapProperty(r, { media: byId.get(r.id) }));
}

export function mapProperty(row, { media = row ? mediaOf([row.id]) : [] } = {}) {
  if (!row) return null;
  const contact = listingContact(row);
  // Alt text is built from the listing details (lib/seo.js) plus the caption.
  const images = media
    .filter((m) => m.kind === "image")
    .map(({ url, caption }, index) => ({ url, caption, alt: imageAlt(row, { caption, index }) }));
  let amenities = [];
  try {
    amenities = JSON.parse(row.amenities || "[]");
  } catch {
    amenities = [];
  }
  const place = row.region === "India" ? findCity(row.city, row.state) : null;
  return {
    id: row.id,
    title: row.title,
    location: row.location,
    city: row.city || row.location?.split(",")[0]?.trim() || "",
    price: row.price,
    type: row.type,
    status: row.status,
    region: row.region,
    slug: row.slug,
    metaTitle: row.meta_title,
    metaDescription: row.meta_description,
    description: row.description,
    area: row.area,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    amenities,
    // Listing details added for owner/agent listings (Phase 3).
    purpose: row.purpose || "sale",
    category: row.category || "residential",
    bhk: row.bhk ?? row.bedrooms ?? null,
    locality: row.locality || "",
    state: row.state || place?.state || "",
    citySlug: place?.slug || "",
    // Map position: the lister's own point, else the middle of the area (approx).
    point: row.region === "India" ? pointOf(row) : null,
    approvals: readApprovals(row.approvals),
    reraName: reraName(row.state || place?.state),
    pincode: row.pincode || "",
    furnishing: row.furnishing || "",
    floorNo: row.floor_no ?? null,
    totalFloors: row.total_floors ?? null,
    facing: row.facing || "",
    carpetArea: row.carpet_area ?? null,
    superArea: row.super_area ?? null,
    plotArea: row.plot_area ?? null,
    areaUnit: row.area_unit || "sqft",
    priceNegotiable: Boolean(row.price_negotiable),
    maintenance: row.maintenance ?? null,
    deposit: row.deposit ?? null,
    availableFrom: row.available_from || "",
    preferredTenants: row.preferred_tenants || "",
    possession: row.possession || "",
    propertyAge: row.property_age || "",
    transactionType: row.transaction_type || "",
    ownership: row.ownership || "",
    coveredParking: row.covered_parking ?? null,
    openParking: row.open_parking ?? null,
    otherRooms: (() => { try { return JSON.parse(row.other_rooms || "[]"); } catch { return []; } })(),
    // New-project listings (purpose "project").
    priceMax: row.price_max ?? null,
    areaMax: row.area_max ?? null,
    reraNumber: row.rera_number || "",
    projectStatus: row.project_status || "",
    possessionDate: row.possession_date || "",
    configurations: (() => {
      try {
        return JSON.parse(row.configurations || "[]");
      } catch {
        return [];
      }
    })(),
    totalUnits: row.total_units ?? null,
    totalTowers: row.total_towers ?? null,
    projectArea: row.project_area ?? null,
    builderName: row.builder_name || "",
    latitude: row.latitude ?? null,
    longitude: row.longitude ?? null,
    videoUrl: row.video_url || "",
    coverUrl: row.cover_url || images[0]?.url || "",
    coverAlt: imageAlt(row, { caption: images[0]?.caption }),
    images,
    floorPlans: media
      .filter((m) => m.kind === "floor_plan")
      .map(({ url, caption }) => ({ url, caption, alt: imageAlt(row, { caption, kind: "floor_plan" }) })),
    listedBy: builderContact(row) ? "builder" : row.listed_by || "admin",
    ownerListing: Boolean(row.owner_user_id || row.organization_id),
    // Never the number itself: buyers get it from the contact endpoint.
    listerName: publicListerName(row, contact),
    listerPhoto: listerPhoto(row),
    canCall: Boolean(contact.phone),
    moderationStatus: row.moderation_status || "approved",
    trustScore: row.trust_score || 0,
    priceLabel: row.price_label || "",
    featured: Boolean(row.featured_until && row.featured_until > new Date().toISOString()),
    reraVerified: row.rera_check === "verified",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapLead(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    interest: row.interest,
    region: row.region,
    status: row.status,
    message: row.message,
    source: row.source,
    date: row.date,
    createdAt: row.created_at,
  };
}

export function mapFaq(row) {
  if (!row) return null;
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    category: row.category,
    region: row.region,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSeoPage(row) {
  if (!row) return null;
  return {
    id: row.id,
    pageType: row.page_type,
    region: row.region,
    slugPattern: row.slug_pattern,
    metaTitleTemplate: row.meta_title_template,
    metaDescriptionTemplate: row.meta_description_template,
    contentBodyTemplate: row.content_body_template,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSettings(row) {
  if (!row) return null;
  return {
    region: row.region,
    siteName: row.site_name,
    email: row.email,
    phone: row.phone,
    address: row.address,
    currency: row.currency,
    locale: row.locale,
    url: row.url,
    updatedAt: row.updated_at,
  };
}

export function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
  };
}

export function mapBanner(row) {
  if (!row) return null;
  return {
    id: row.id,
    region: row.region,
    placement: row.placement,
    imageUrl: row.image_url,
    mobileImageUrl: row.mobile_image_url,
    title: row.title,
    subtitle: row.subtitle,
    linkUrl: row.link_url,
    linkLabel: row.link_label,
    sortOrder: row.sort_order,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
