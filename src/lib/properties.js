// Listing helpers shared by the dashboard, admin and public routes.

import db from "../db.js";
import { imageAlt } from "./seo.js";
import { readApprovals, reraName } from "./approvals.js";
import { findCity } from "./geo.js";
import { signedUrl } from "./privateFiles.js";

// sale = resale / ready property, rent, project = a builder's new project.
export const PURPOSES = ["sale", "rent", "project"];
export const PROJECT_STATUSES = ["", "upcoming", "under_construction", "ready"];
export const CATEGORIES = ["residential", "commercial", "land"];
export const TYPES = {
  residential: ["Apartment", "Independent House", "Villa", "Builder Floor", "Penthouse", "Studio", "Row House"],
  commercial: ["Office", "Shop", "Showroom", "Warehouse", "Co-working"],
  land: ["Residential Plot", "Commercial Plot", "Agricultural Land", "Industrial Plot"],
};
export const FURNISHING = ["", "unfurnished", "semi", "full"];
export const TENANTS = ["", "any", "family", "bachelors", "boys", "girls", "couples", "students", "professionals", "company"];
export const TRANSACTION_TYPES = ["", "new", "resale"];
export const OWNERSHIP = ["", "freehold", "leasehold", "cooperative", "poa"];
export const OTHER_ROOMS = ["Pooja room", "Study room", "Servant room", "Store room"];
export const FACING = ["", "north", "south", "east", "west", "north-east", "north-west", "south-east", "south-west"];

const parse = (s, f) => {
  try {
    return JSON.parse(s);
  } catch {
    return f;
  }
};

export function mediaOf(propertyId) {
  return db
    .prepare("SELECT id, kind, url, caption FROM property_media WHERE property_id = ? ORDER BY kind, sort_order, created_at")
    .all(propertyId);
}

// Engagement counts shown to the lister and admins: unique daily views,
// saves (likes), shares, WhatsApp and call clicks, and leads received.
export function statsOf(p) {
  const one = (sql) => db.prepare(sql).get(p.id)?.n || 0;
  return {
    views: p.views || 0,
    saves: one("SELECT COUNT(*) n FROM saved_properties WHERE property_id = ?"),
    shares: p.shares || 0,
    whatsapp: p.whatsapp_clicks || 0,
    calls: p.call_clicks || 0,
    leads: one("SELECT COUNT(*) n FROM leads WHERE property_id = ? AND deleted_at IS NULL"),
  };
}

// Public status a visitor sees.
export function liveState(p) {
  if (p.deleted_at) return "deleted";
  if (p.status === "Sold") return "sold";
  if (p.moderation_status === "pending") return "in_review";
  if (p.moderation_status === "rejected") return "rejected";
  if (p.moderation_status === "changes_requested") return "changes_requested";
  if (p.moderation_status === "draft") return "draft";
  if (p.paused) return "paused";
  return p.status === "Active" ? "live" : "draft";
}

export function mapListing(p, { media = true, owner = false } = {}) {
  if (!p) return null;
  const m = media ? mediaOf(p.id) : [];
  const images = m.filter((x) => x.kind === "image");
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    region: p.region,
    purpose: p.purpose,
    category: p.category,
    type: p.type,
    description: p.description,
    price: p.price,
    priceMax: p.price_max ?? null,
    priceNegotiable: Boolean(p.price_negotiable),
    maintenance: p.maintenance,
    deposit: p.deposit,
    bhk: p.bhk,
    bedrooms: p.bedrooms,
    bathrooms: p.bathrooms,
    balconies: p.balconies,
    furnishing: p.furnishing,
    floorNo: p.floor_no,
    totalFloors: p.total_floors,
    facing: p.facing,
    area: p.area,
    carpetArea: p.carpet_area,
    areaMax: p.area_max ?? null,
    superArea: p.super_area,
    plotArea: p.plot_area,
    areaUnit: p.area_unit,
    possession: p.possession,
    propertyAge: p.property_age,
    transactionType: p.transaction_type || "",
    ownership: p.ownership || "",
    coveredParking: p.covered_parking ?? null,
    openParking: p.open_parking ?? null,
    otherRooms: parse(p.other_rooms || "[]", []),
    reraNumber: p.rera_number || "",
    projectStatus: p.project_status || "",
    possessionDate: p.possession_date || "",
    configurations: parse(p.configurations || "[]", []),
    totalUnits: p.total_units ?? null,
    totalTowers: p.total_towers ?? null,
    projectArea: p.project_area ?? null,
    builderName: p.builder_name || "",
    approvals: readApprovals(p.approvals).map((a) => a.id),
    approvalBadges: readApprovals(p.approvals),
    reraName: reraName(p.state || findCity(p.city)?.state),
    city: p.city,
    locality: p.locality,
    location: p.location,
    address: owner ? p.address : "",
    pincode: p.pincode,
    latitude: p.latitude,
    longitude: p.longitude,
    amenities: parse(p.amenities || "[]", []),
    videoUrl: p.video_url,
    coverUrl: p.cover_url || images[0]?.url || "",
    coverAlt: imageAlt(p, { caption: images[0]?.caption }),
    availableFrom: p.available_from || "",
    preferredTenants: p.preferred_tenants || "",
    contactName: p.contact_name || "",
    contactPhone: p.contact_phone || "",
    whatsappPhone: p.whatsapp_phone || "",
    images: images.map(({ url, caption }, index) => ({ url, caption, alt: imageAlt(p, { caption, index }) })),
    floorPlans: m.filter((x) => x.kind === "floor_plan").map(({ url, caption }) => ({ url, caption, alt: imageAlt(p, { caption, kind: "floor_plan" }) })),
    documents: owner ? m.filter((x) => x.kind === "document").map(({ url, caption }) => ({ url, caption, viewUrl: signedUrl(url) })) : [],
    listedBy: p.listed_by,
    status: p.status,
    stateName: p.state || findCity(p.city)?.state || "",
    state: liveState(p),
    moderationStatus: p.moderation_status,
    moderationNote: owner ? p.moderation_note : "",
    paused: Boolean(p.paused),
    views: p.views,
    ...(owner ? { stats: statsOf(p) } : {}),
    organizationId: p.organization_id,
    trustScore: p.trust_score || 0,
    priceLabel: p.price_label || "",
    featured: Boolean(p.featured_until && p.featured_until > new Date().toISOString()),
    submittedAt: p.submitted_at,
    approvedAt: p.approved_at,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

export function slugify(t) {
  return String(t)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 80);
}

const TYPE_WORDS = { Apartment: "flat" };
const typeWord = (t) => TYPE_WORDS[t] || String(t || "property").toLowerCase();
const inrText = (n) => (n >= 1e7 ? `₹${+(n / 1e7).toFixed(2)} Cr` : n >= 1e5 ? `₹${+(n / 1e5).toFixed(2)} lakh` : `₹${Math.round(n).toLocaleString("en-IN")}`);
const UNIT_WORDS = { sqft: "sq ft", sqm: "sq m", sqyd: "sq yd", acre: "acre" };

// A plain title from the details, for listings posted without one:
// "2 BHK flat for rent in Baner, Pune".
export function autoTitle(v) {
  const place = [v.locality, v.city].filter(Boolean).join(", ");
  if (v.purpose === "project") return [v.builder_name, "new project", place && `in ${place}`].filter(Boolean).join(" ");
  const bhk = v.category === "residential" && v.bhk != null ? (v.bhk === 0 ? "1 RK " : `${v.bhk} BHK `) : "";
  return `${bhk}${typeWord(v.type)} for ${v.purpose === "rent" ? "rent" : "sale"}${place ? ` in ${place}` : ""}`.replace(/^./, (c) => c.toUpperCase());
}

// A factual description built only from what the lister entered, used when they
// skip writing one. Nothing is added that the listing does not say.
export function autoDescription(p) {
  const unit = UNIT_WORDS[p.area_unit] || "sq ft";
  const place = [p.locality, p.city].filter(Boolean).join(", ");
  const out = [];
  if (p.purpose === "project") {
    const configs = parse(p.configurations || "[]", []);
    out.push(`${p.title}${place ? ` in ${place}` : ""}${p.builder_name ? ` by ${p.builder_name}` : ""}.`);
    if (configs.length) out.push(`Unit types: ${configs.join(", ")}.`);
    if (p.carpet_area) out.push(`Carpet area from ${p.carpet_area}${p.area_max ? ` to ${p.area_max}` : ""} ${unit}.`);
    if (p.price > 0) out.push(`Prices start at ${inrText(p.price)}${p.price_max ? ` and go up to ${inrText(p.price_max)}` : ""}.`);
    if (p.rera_number) out.push(`RERA number ${p.rera_number}.`);
  } else {
    out.push(`${autoTitle(p)}.`);
    const area = p.category === "land" ? p.plot_area : p.carpet_area || p.super_area;
    if (area) out.push(`${p.category === "land" ? "Plot" : p.carpet_area ? "Carpet" : "Super built-up"} area ${area} ${unit}.`);
    if (p.purpose === "sale" && p.transaction_type) out.push(p.transaction_type === "new" ? "New property (first sale)." : "Resale property.");
    if (p.bathrooms) out.push(`${p.bathrooms} bathroom${p.bathrooms > 1 ? "s" : ""}.`);
    if (p.floor_no != null && p.category !== "land") out.push(p.floor_no === 0 ? "On the ground floor." : `On floor ${p.floor_no}${p.total_floors ? ` of ${p.total_floors}` : ""}.`);
    const furn = { unfurnished: "Unfurnished", semi: "Semi-furnished", full: "Fully furnished" }[p.furnishing];
    if (furn) out.push(`${furn}.`);
    const park = [p.covered_parking ? `${p.covered_parking} covered` : "", p.open_parking ? `${p.open_parking} open` : ""].filter(Boolean).join(" and ");
    if (park) out.push(`Parking: ${park}.`);
    const rooms = parse(p.other_rooms || "[]", []);
    if (rooms.length) out.push(`Also has: ${rooms.join(", ").toLowerCase()}.`);
    const own = { freehold: "Freehold", leasehold: "Leasehold", cooperative: "Co-operative society", poa: "Power of attorney" }[p.ownership];
    if (own && p.purpose === "sale") out.push(`Ownership: ${own.toLowerCase()}.`);
    if (p.purpose === "rent") {
      if (p.price > 0) out.push(`Monthly rent ${inrText(p.price)}${p.deposit ? ` with a security deposit of ${inrText(p.deposit)}` : ""}.`);
      if (p.available_from) out.push(`Available from ${new Date(`${p.available_from}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}.`);
      const who = { family: "families only", bachelors: "bachelors", boys: "boys only", girls: "girls only", couples: "couples", students: "students", professionals: "working professionals", company: "company lease", any: "anyone" }[p.preferred_tenants];
      if (who) out.push(`Preferred tenants: ${who}.`);
    } else if (p.price > 0) {
      out.push(`Expected price ${inrText(p.price)}${p.price_negotiable ? ", negotiable" : ""}.`);
    }
  }
  const am = parse(p.amenities || "[]", []);
  if (am.length) out.push(`Amenities: ${am.slice(0, 12).join(", ")}.`);
  return out.join(" ");
}

// Before review: fills the description from the details if the lister left it short.
export function fillAutoText(p) {
  if ((p.description || "").trim().length >= 30) return p;
  const description = autoDescription(p);
  db.prepare("UPDATE properties SET description = ? WHERE id = ?").run(description, p.id);
  return { ...p, description };
}

// What a listing still needs before it can be sent for review.
export function missingForSubmit(p) {
  const miss = [];
  if (!p.title || p.title.length < 10) miss.push("A title of at least 10 characters");
  if (!p.city) miss.push("City");
  if (!p.locality) miss.push("Locality");
  if (p.purpose === "project") {
    if (!(p.price > 0)) miss.push("Starting price");
    if (!p.project_status) miss.push("Project status (upcoming, under construction or ready)");
    if (p.category === "residential" && parse(p.configurations || "[]", []).length < 1) miss.push("Unit types on offer (for example 2 BHK, 3 BHK)");
  } else {
    if (!(p.price > 0)) miss.push("Price");
    if (p.category !== "land" && !(p.carpet_area > 0 || p.super_area > 0 || p.area > 0)) miss.push("Area");
    if (p.category === "land" && !(p.plot_area > 0 || p.area > 0)) miss.push("Plot area");
    if (p.category === "residential" && !(p.bhk >= 0 && p.bhk !== null)) miss.push("BHK");
  }
  const imgs = db.prepare("SELECT COUNT(*) n FROM property_media WHERE property_id = ? AND kind = 'image'").get(p.id).n;
  if (imgs < 1) miss.push("At least one photo");
  return miss;
}
