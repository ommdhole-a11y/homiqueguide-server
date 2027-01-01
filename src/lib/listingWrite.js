// Creating and editing listings. One set of fields and rules for every place
// a listing is written: the user dashboard (/api/app/properties) and the admin
// panel (/api/admin/listings).

import { nanoid } from "nanoid";
import db from "../db.js";
import { normalizeRegion } from "../middleware/auth.js";
import { PURPOSES, CATEGORIES, TYPES, FURNISHING, FACING, PROJECT_STATUSES, TENANTS, TRANSACTION_TYPES, OWNERSHIP, OTHER_ROOMS, slugify, autoTitle } from "./properties.js";
import { keyFromUrl } from "./storage.js";
import { str, text, num, oneOf } from "../routes/app/helpers.js";
import { normalizePhone } from "./validate.js";
import { cleanApprovals } from "./approvals.js";
import { findCity } from "./geo.js";
import { refreshListing } from "./trust/index.js";
import { mayUseDocument, mayShowPublicly } from "./privateFiles.js";

const AMENITY_MAX = 40;
export const MEDIA_MAX = { image: 30, floor_plan: 10, document: 10 };
const flatUpload = /^\/uploads\/[A-Za-z0-9_-]+\.(webp|pdf)$/;
const videoUrl = /^https:\/\/(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|vimeo\.com\/)[\w\-?=&/.]+$/i;

// YYYY-MM-DD that exists on the calendar (no 31 February).
const realDate = (s) => {
  const m = /^(20\d\d)-(\d\d)-(\d\d)$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

const asList = (value, fallbackJson) => {
  if (value === null || value === undefined) {
    try {
      return JSON.parse(fallbackJson || "[]");
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
};

// Validates the editable fields. Returns { v, errors } with database column names.
export function readFields(b, existing = {}) {
  const errors = {};
  const pick = (k, fallback) => (b[k] === undefined ? fallback : b[k]);
  const category = oneOf(pick("category", existing.category), CATEGORIES, "residential");
  const typeList = TYPES[category];
  const purpose = oneOf(pick("purpose", existing.purpose), PURPOSES, "sale");
  const isProject = purpose === "project";
  const v = {
    title: str(pick("title", existing.title || ""), 150),
    purpose,
    category,
    type: typeList.includes(pick("type", existing.type)) ? pick("type", existing.type) : typeList[0],
    description: text(pick("description", existing.description || ""), 5000),
    price: num(pick("price", existing.price)),
    price_max: num(pick("priceMax", existing.price_max)),
    price_negotiable: pick("priceNegotiable", Boolean(existing.price_negotiable)) ? 1 : 0,
    maintenance: num(pick("maintenance", existing.maintenance)),
    deposit: num(pick("deposit", existing.deposit)),
    bhk: num(pick("bhk", existing.bhk), { max: 20, int: true }),
    bathrooms: num(pick("bathrooms", existing.bathrooms), { max: 20, int: true }),
    balconies: num(pick("balconies", existing.balconies), { max: 20, int: true }),
    furnishing: oneOf(pick("furnishing", existing.furnishing || ""), FURNISHING, ""),
    floor_no: num(pick("floorNo", existing.floor_no), { min: -3, max: 200, int: true }),
    total_floors: num(pick("totalFloors", existing.total_floors), { max: 200, int: true }),
    facing: oneOf(pick("facing", existing.facing || ""), FACING, ""),
    carpet_area: num(pick("carpetArea", existing.carpet_area), { max: 1e7 }),
    area_max: num(pick("areaMax", existing.area_max), { max: 1e7 }),
    super_area: num(pick("superArea", existing.super_area), { max: 1e7 }),
    plot_area: num(pick("plotArea", existing.plot_area), { max: 1e9 }),
    area_unit: oneOf(pick("areaUnit", existing.area_unit), ["sqft", "sqm", "sqyd", "acre"], "sqft"),
    possession: oneOf(pick("possession", existing.possession || ""), ["", "ready", "under_construction"], ""),
    property_age: oneOf(pick("propertyAge", existing.property_age || ""), ["", "new", "0-1", "1-5", "5-10", "10+"], ""),
    rera_number: str(pick("reraNumber", existing.rera_number || ""), 60),
    project_status: oneOf(pick("projectStatus", existing.project_status || ""), PROJECT_STATUSES, ""),
    possession_date: str(pick("possessionDate", existing.possession_date || ""), 7),
    total_units: num(pick("totalUnits", existing.total_units), { max: 100000, int: true }),
    total_towers: num(pick("totalTowers", existing.total_towers), { max: 500, int: true }),
    project_area: num(pick("projectArea", existing.project_area), { max: 100000 }),
    builder_name: str(pick("builderName", existing.builder_name || ""), 120),
    city: str(pick("city", existing.city || ""), 80),
    state: str(pick("stateName", existing.state || ""), 60),
    locality: str(pick("locality", existing.locality || ""), 120),
    address: str(pick("address", existing.address || ""), 300),
    pincode: str(pick("pincode", existing.pincode || ""), 12),
    latitude: num(pick("latitude", existing.latitude), { min: -90, max: 90 }),
    longitude: num(pick("longitude", existing.longitude), { min: -180, max: 180 }),
    video_url: str(pick("videoUrl", existing.video_url || ""), 300),
    contact_name: str(pick("contactName", existing.contact_name || ""), 80),
    contact_phone: str(pick("contactPhone", existing.contact_phone || ""), 20),
    whatsapp_phone: str(pick("whatsappPhone", existing.whatsapp_phone || ""), 20),
    available_from: str(pick("availableFrom", existing.available_from || ""), 10),
    preferred_tenants: oneOf(pick("preferredTenants", existing.preferred_tenants || ""), TENANTS, ""),
    transaction_type: oneOf(pick("transactionType", existing.transaction_type || ""), TRANSACTION_TYPES, ""),
    ownership: oneOf(pick("ownership", existing.ownership || ""), OWNERSHIP, ""),
    covered_parking: num(pick("coveredParking", existing.covered_parking), { max: 50, int: true }),
    open_parking: num(pick("openParking", existing.open_parking), { max: 50, int: true }),
    // Property listings are on the India site only.
    region: normalizeRegion(pick("region", existing.region)) || "India",
  };
  v.amenities = JSON.stringify(
    asList(pick("amenities", null), existing.amenities).map((a) => str(a, 60)).filter(Boolean).slice(0, AMENITY_MAX)
  );
  v.approvals = JSON.stringify(cleanApprovals(asList(pick("approvals", null), existing.approvals)));
  // The state follows the city, so "Nagpur" alone is enough.
  if (v.city && !v.state) v.state = findCity(v.city)?.state || "";
  v.other_rooms = JSON.stringify(
    [...new Set(asList(pick("otherRooms", null), existing.other_rooms).filter((r) => OTHER_ROOMS.includes(r)))]
  );
  v.configurations = JSON.stringify(
    [...new Set(asList(pick("configurations", null), existing.configurations).map((a) => str(a, 30)).filter(Boolean))].slice(0, 15)
  );

  // Fields that only mean something for one listing type are cleared otherwise,
  // so a listing switched from "New project" to "Sell" shows no stale ranges.
  if (!isProject) {
    // A new flat still being built keeps its possession month.
    const keepDate = purpose === "sale" && v.possession === "under_construction";
    Object.assign(v, { price_max: null, area_max: null, project_status: "", ...(keepDate ? {} : { possession_date: "" }), total_units: null, total_towers: null, project_area: null, configurations: "[]" });
  } else {
    Object.assign(v, { deposit: null, furnishing: "", floor_no: null, property_age: "", bhk: null, balconies: null, bathrooms: null, transaction_type: "", covered_parking: null, open_parking: null, other_rooms: "[]" });
  }
  if (purpose !== "rent") Object.assign(v, { deposit: null, available_from: "", preferred_tenants: "" });
  // New booking / resale and ownership are sale questions.
  if (purpose === "rent") Object.assign(v, { transaction_type: "", ownership: "" });
  if (v.category === "land") Object.assign(v, { covered_parking: null, open_parking: null });
  if (v.category !== "residential") v.other_rooms = "[]";
  // Possession (ready / under construction) is a buying question: rentals and
  // projects use "available from" and the project status instead.
  if (purpose !== "sale" || v.category === "land") v.possession = "";
  // Posted without a title: name it from the details ("2 BHK flat for rent in Baner, Pune").
  // An auto title the lister never changed follows the details (adding BHK later updates it).
  const wasAuto = existing.title && existing.purpose !== "project" && existing.title === autoTitle(existing).slice(0, 150);
  if (!isProject && (!v.title || (wasAuto && v.title === existing.title))) v.title = autoTitle(v).slice(0, 150);

  for (const [k, label] of [
    ["price", "price"], ["price_max", "maximum price"], ["maintenance", "maintenance"], ["deposit", "deposit"], ["bhk", "BHK"],
    ["bathrooms", "bathrooms"], ["balconies", "balconies"], ["floor_no", "floor"], ["total_floors", "total floors"],
    ["carpet_area", "carpet area"], ["area_max", "largest unit size"], ["super_area", "super area"], ["plot_area", "plot area"],
    ["latitude", "latitude"], ["longitude", "longitude"], ["total_units", "number of units"], ["total_towers", "number of towers"],
    ["project_area", "project land area"],
  ]) {
    if (v[k] === undefined) errors[k] = `Enter a valid ${label}.`;
  }
  for (const k of ["contact_phone", "whatsapp_phone"]) {
    if (!v[k]) continue;
    const p = normalizePhone(v[k]);
    if (p) v[k] = p;
    else errors[k] = "Enter a valid mobile number.";
  }
  if (v.title && v.title.length < 5) errors.title = "Title is too short.";
  if (v.pincode && !/^[A-Za-z0-9 -]{3,10}$/.test(v.pincode)) errors.pincode = "Enter a valid PIN / postcode.";
  if (v.video_url && !videoUrl.test(v.video_url)) errors.video_url = "Use a YouTube or Vimeo link.";
  if (v.floor_no != null && v.total_floors != null && v.floor_no > v.total_floors) errors.floor_no = "Floor is above the total floors.";
  if (v.super_area && v.carpet_area && v.carpet_area > v.super_area && !isProject) errors.carpet_area = "Carpet area cannot exceed super area.";
  if (v.price_max != null && v.price != null && v.price_max < v.price) errors.price_max = "The highest price must be more than the starting price.";
  if (v.area_max != null && v.carpet_area != null && v.area_max < v.carpet_area) errors.area_max = "The largest unit must be bigger than the smallest.";
  if (v.possession_date && !/^20\d\d-(0[1-9]|1[0-2])$/.test(v.possession_date)) errors.possession_date = "Choose a month and year.";
  if (v.available_from && !realDate(v.available_from)) errors.available_from = "Choose a date.";
  return { v, errors };
}

const keyMap = {
  floor_no: "floorNo", total_floors: "totalFloors", carpet_area: "carpetArea", super_area: "superArea",
  plot_area: "plotArea", video_url: "videoUrl", price_negotiable: "priceNegotiable", price_max: "priceMax",
  area_max: "areaMax", rera_number: "reraNumber", project_status: "projectStatus", possession_date: "possessionDate",
  total_units: "totalUnits", total_towers: "totalTowers", project_area: "projectArea", builder_name: "builderName",
  contact_name: "contactName", contact_phone: "contactPhone", whatsapp_phone: "whatsappPhone",
  available_from: "availableFrom", preferred_tenants: "preferredTenants", transaction_type: "transactionType",
  covered_parking: "coveredParking", open_parking: "openParking", other_rooms: "otherRooms", state: "stateName",
};
export const fieldErrors = (errors) => Object.fromEntries(Object.entries(errors).map(([k, m]) => [keyMap[k] || k, m]));

const location = (v) => [v.locality, v.city].filter(Boolean).join(", ");
const areaOf = (v) => v.carpet_area ?? v.super_area ?? v.plot_area ?? null;

// Columns written from readFields() on create and update.
const COLS = [
  "title", "city", "price", "type", "region", "description", "bathrooms", "amenities", "purpose", "category", "bhk",
  "balconies", "furnishing", "floor_no", "total_floors", "facing", "carpet_area", "super_area", "plot_area", "area_unit",
  "price_negotiable", "maintenance", "deposit", "possession", "property_age", "locality", "address", "pincode", "latitude",
  "longitude", "video_url", "price_max", "area_max", "rera_number", "project_status", "possession_date", "configurations",
  "total_units", "total_towers", "project_area", "builder_name", "contact_name", "contact_phone", "whatsapp_phone",
  "available_from", "preferred_tenants", "transaction_type", "ownership", "covered_parking", "open_parking", "other_rooms", "state", "approvals",
];

export function makeSlug(v, id) {
  const title = String(v.title || "");
  const lead = v.purpose === "project" || /\bbhk\b/i.test(title) ? "" : v.bhk ? `${v.bhk}-bhk-` : "";
  // Auto titles already name the place ("… in Baner, Pune"): do not repeat it.
  const has = (w) => w && title.toLowerCase().includes(String(w).toLowerCase());
  const place = [v.locality, v.city].filter((w) => !has(w)).join("-");
  return `${slugify(`${lead}${title}-${place}`) || "property"}-${id.slice(0, 6).toLowerCase()}`;
}

export function insertListing(v, { owner = null, org = null, listedBy, createdBy, moderation = "draft" }) {
  const id = nanoid();
  db.prepare(
    `INSERT INTO properties (id, slug, location, area, bedrooms, status, owner_user_id, organization_id, listed_by,
       moderation_status, created_by, ${COLS.join(", ")})
     VALUES (@id, @slug, @location, @area, @bhk, 'Draft', @owner, @org, @listedBy, @moderation, @createdBy, ${COLS.map((c) => `@${c}`).join(", ")})`
  ).run({
    ...v,
    id,
    slug: makeSlug(v, id),
    price: v.price ?? 0,
    location: location(v),
    area: areaOf(v),
    owner,
    org,
    listedBy,
    moderation,
    createdBy,
  });
  refreshListing(id);
  return id;
}

// backToDraft: a change to a live or rejected listing made by its owner must be reviewed again.
export function updateListing(id, v, { backToDraft = false } = {}) {
  const before = db.prepare("SELECT rera_number FROM properties WHERE id = ?").get(id)?.rera_number || "";
  db.prepare(
    `UPDATE properties SET ${COLS.map((c) => `${c}=@${c}`).join(", ")}, location=@location, area=@area, bedrooms=@bhk,
       moderation_status = CASE WHEN @back THEN 'draft' ELSE moderation_status END,
       status = CASE WHEN @back THEN 'Draft' ELSE status END,
       updated_at=datetime('now') WHERE id=@id`
  ).run({ ...v, id, price: v.price ?? 0, location: location(v), area: areaOf(v), back: backToDraft ? 1 : 0 });
  // Until a listing has ever been public its address can follow the details
  // (the first save knows only type and place; BHK comes a step later).
  db.prepare("UPDATE properties SET slug = ? WHERE id = ? AND approved_at IS NULL AND status = 'Draft' AND moderation_status IN ('draft', 'changes_requested')").run(makeSlug(v, id), id);
  // A changed RERA number has to be checked again.
  db.prepare("UPDATE properties SET rera_check = '', rera_checked_at = NULL, rera_completion = '' WHERE id = ? AND rera_number <> ?").run(id, before);
  refreshListing(id);
}

// A photo must be one of our stored images; documents and PDFs stay on the API server.
function validMediaUrl(kind, url) {
  if (kind !== "document" && keyFromUrl(url)) return true;
  return flatUpload.test(url || "");
}

// Replaces the full media list in the given order (first photo is the cover).
// Returns an error message, or null when saved.
export function replaceMedia(propertyId, items, { backToDraft = false, userId = null, staff = false } = {}) {
  const counts = { image: 0, floor_plan: 0, document: 0 };
  const clean = [];
  for (const it of Array.isArray(items) ? items : []) {
    const kind = oneOf(it?.kind, ["image", "floor_plan", "document"], null);
    if (!kind || !validMediaUrl(kind, it.url)) return "One of the files is not valid. Upload it again.";
    if (kind === "image" && !it.url.endsWith(".webp")) return "Photos must be images.";
    if (kind === "document" ? !mayUseDocument(it.url, { userId, staff, propertyId }) : !mayShowPublicly(it.url)) return "One of the files is not valid. Upload it again.";
    if (++counts[kind] > MEDIA_MAX[kind]) return `Too many files of one type (max ${MEDIA_MAX[kind]}).`;
    clean.push({ kind, url: it.url, caption: str(it.caption, 120) });
  }
  db.transaction(() => {
    db.prepare("DELETE FROM property_media WHERE property_id = ?").run(propertyId);
    const ins = db.prepare("INSERT INTO property_media (id, property_id, kind, url, caption, sort_order) VALUES (?, ?, ?, ?, ?, ?)");
    clean.forEach((m, i) => ins.run(nanoid(), propertyId, m.kind, m.url, m.caption, i));
    const cover = clean.find((m) => m.kind === "image")?.url || "";
    db.prepare(
      `UPDATE properties SET cover_url = ?, updated_at = datetime('now'),
         moderation_status = CASE WHEN ? THEN 'draft' ELSE moderation_status END,
         status = CASE WHEN ? THEN 'Draft' ELSE status END WHERE id = ?`
    ).run(cover, backToDraft ? 1 : 0, backToDraft ? 1 : 0, propertyId);
  })();
  refreshListing(propertyId);
  return null;
}
