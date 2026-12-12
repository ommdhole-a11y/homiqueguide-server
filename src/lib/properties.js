// Listing helpers shared by the dashboard, admin and public routes.

import db from "../db.js";
import { imageAlt } from "./seo.js";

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
    reraNumber: p.rera_number || "",
    projectStatus: p.project_status || "",
    possessionDate: p.possession_date || "",
    configurations: parse(p.configurations || "[]", []),
    totalUnits: p.total_units ?? null,
    totalTowers: p.total_towers ?? null,
    projectArea: p.project_area ?? null,
    builderName: p.builder_name || "",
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
    contactName: p.contact_name || "",
    contactPhone: p.contact_phone || "",
    whatsappPhone: p.whatsapp_phone || "",
    images: images.map(({ url, caption }, index) => ({ url, caption, alt: imageAlt(p, { caption, index }) })),
    floorPlans: m.filter((x) => x.kind === "floor_plan").map(({ url, caption }) => ({ url, caption, alt: imageAlt(p, { caption, kind: "floor_plan" }) })),
    documents: owner ? m.filter((x) => x.kind === "document").map(({ url, caption }) => ({ url, caption })) : [],
    listedBy: p.listed_by,
    status: p.status,
    state: liveState(p),
    moderationStatus: p.moderation_status,
    moderationNote: owner ? p.moderation_note : "",
    paused: Boolean(p.paused),
    views: p.views,
    organizationId: p.organization_id,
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
  if (!p.description || p.description.length < 30) miss.push("A description of at least 30 characters");
  const imgs = db.prepare("SELECT COUNT(*) n FROM property_media WHERE property_id = ? AND kind = 'image'").get(p.id).n;
  if (imgs < 1) miss.push("At least one photo");
  return miss;
}
