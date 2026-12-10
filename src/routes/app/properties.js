// Phase 3: listings owned by the signed-in user or their company.
// Flow: draft -> submit -> admin review (approve / reject / request changes)
// -> live. Editing a live listing sends it back for review.

import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../../db.js";
import { audit } from "../../lib/security.js";
import { normalizeRegion } from "../../middleware/auth.js";
import { PROPERTY_SCOPE, findPropertyFor, canEditProperty, orgRole, memberships } from "../../lib/access.js";
import {
  PURPOSES,
  CATEGORIES,
  TYPES,
  FURNISHING,
  FACING,
  mapListing,
  slugify,
  missingForSubmit,
} from "../../lib/properties.js";
import { fail, notFound, str, text, num, oneOf, page } from "./helpers.js";

const router = Router();
const AMENITY_MAX = 40;
const MEDIA_MAX = { image: 30, floor_plan: 10, document: 10 };
const uploadUrl = /^\/uploads\/[A-Za-z0-9_-]+\.(webp|pdf)$/;
const videoUrl = /^https:\/\/(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|vimeo\.com\/)[\w\-?=&/.]+$/i;

// Validates the editable fields. Returns { values, errors }.
function readFields(b, existing = {}) {
  const errors = {};
  const pick = (k, fallback) => (b[k] === undefined ? fallback : b[k]);
  const category = oneOf(pick("category", existing.category), CATEGORIES, "residential");
  const typeList = TYPES[category];
  const v = {
    title: str(pick("title", existing.title || ""), 150),
    purpose: oneOf(pick("purpose", existing.purpose), PURPOSES, "sale"),
    category,
    type: typeList.includes(pick("type", existing.type)) ? pick("type", existing.type) : typeList[0],
    description: text(pick("description", existing.description || ""), 5000),
    price: num(pick("price", existing.price)),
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
    super_area: num(pick("superArea", existing.super_area), { max: 1e7 }),
    plot_area: num(pick("plotArea", existing.plot_area), { max: 1e9 }),
    area_unit: oneOf(pick("areaUnit", existing.area_unit), ["sqft", "sqm", "sqyd", "acre"], "sqft"),
    possession: oneOf(pick("possession", existing.possession || ""), ["", "ready", "under_construction"], ""),
    property_age: oneOf(pick("propertyAge", existing.property_age || ""), ["", "new", "0-1", "1-5", "5-10", "10+"], ""),
    city: str(pick("city", existing.city || ""), 80),
    locality: str(pick("locality", existing.locality || ""), 120),
    address: str(pick("address", existing.address || ""), 300),
    pincode: str(pick("pincode", existing.pincode || ""), 12),
    latitude: num(pick("latitude", existing.latitude), { min: -90, max: 90 }),
    longitude: num(pick("longitude", existing.longitude), { min: -180, max: 180 }),
    video_url: str(pick("videoUrl", existing.video_url || ""), 300),
    region: normalizeRegion(pick("region", existing.region)) || "India",
  };
  let amenities = pick("amenities", null);
  if (amenities === null) {
    try {
      amenities = JSON.parse(existing.amenities || "[]");
    } catch {
      amenities = [];
    }
  }
  v.amenities = JSON.stringify(
    (Array.isArray(amenities) ? amenities : []).map((a) => str(a, 60)).filter(Boolean).slice(0, AMENITY_MAX)
  );

  for (const [k, label] of [
    ["price", "price"], ["maintenance", "maintenance"], ["deposit", "deposit"], ["bhk", "BHK"], ["bathrooms", "bathrooms"],
    ["balconies", "balconies"], ["floor_no", "floor"], ["total_floors", "total floors"], ["carpet_area", "carpet area"],
    ["super_area", "super area"], ["plot_area", "plot area"], ["latitude", "latitude"], ["longitude", "longitude"],
  ]) {
    if (v[k] === undefined) errors[k] = `Enter a valid ${label}.`;
  }
  if (v.title && v.title.length < 5) errors.title = "Title is too short.";
  if (v.pincode && !/^[A-Za-z0-9 -]{3,10}$/.test(v.pincode)) errors.pincode = "Enter a valid PIN / postcode.";
  if (v.video_url && !videoUrl.test(v.video_url)) errors.videoUrl = "Use a YouTube or Vimeo link.";
  if (v.floor_no != null && v.total_floors != null && v.floor_no > v.total_floors) errors.floorNo = "Floor is above the total floors.";
  if (v.super_area && v.carpet_area && v.carpet_area > v.super_area) errors.carpetArea = "Carpet area cannot exceed super area.";
  return { v, errors };
}

const keyMap = {
  floor_no: "floorNo", total_floors: "totalFloors", carpet_area: "carpetArea", super_area: "superArea",
  plot_area: "plotArea", video_url: "videoUrl", price_negotiable: "priceNegotiable",
};
const fieldErrors = (errors) => Object.fromEntries(Object.entries(errors).map(([k, m]) => [keyMap[k] || k, m]));

function location(v) {
  return [v.locality, v.city].filter(Boolean).join(", ");
}

// ---------------------------------------------------------------- list / read

router.get("/meta", (_req, res) => {
  res.json({ data: { purposes: PURPOSES, categories: CATEGORIES, types: TYPES, furnishing: FURNISHING, facing: FACING } });
});

router.get("/", (req, res) => {
  const { limit, offset, page: p } = page(req);
  const where = [PROPERTY_SCOPE];
  const params = { me: req.account.id };
  const state = req.query.state;
  if (state === "live") where.push("p.moderation_status = 'approved' AND p.status = 'Active' AND p.paused = 0");
  else if (state === "in_review") where.push("p.moderation_status = 'pending'");
  else if (state === "draft") where.push("p.moderation_status IN ('draft','changes_requested')");
  else if (state === "rejected") where.push("p.moderation_status = 'rejected'");
  else if (state === "paused") where.push("p.paused = 1");
  else if (state === "sold") where.push("p.status = 'Sold'");
  if (req.query.purpose && PURPOSES.includes(req.query.purpose)) {
    where.push("p.purpose = @purpose");
    params.purpose = req.query.purpose;
  }
  if (req.query.q) {
    where.push("(p.title LIKE @q OR p.locality LIKE @q OR p.city LIKE @q)");
    params.q = `%${String(req.query.q).slice(0, 80)}%`;
  }
  const sql = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) n FROM properties p WHERE ${sql}`).get(params).n;
  const rows = db
    .prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM leads l WHERE l.property_id = p.id AND l.deleted_at IS NULL) AS lead_count
       FROM properties p WHERE ${sql} ORDER BY p.updated_at DESC LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset });
  res.json({
    data: rows.map((r) => ({ ...mapListing(r, { owner: true }), leadCount: r.lead_count, canEdit: canEditProperty(req.account.id, r) })),
    total,
    page: p,
    limit,
  });
});

router.get("/:id", (req, res) => {
  const p = findPropertyFor(req.account.id, req.params.id);
  if (!p) return notFound(res, "Listing");
  const history = db
    .prepare("SELECT action, note, created_at FROM moderation_events WHERE property_id = ? ORDER BY created_at DESC LIMIT 30")
    .all(p.id);
  res.json({ data: { ...mapListing(p, { owner: true }), canEdit: canEditProperty(req.account.id, p), history } });
});

// ---------------------------------------------------------------- create / update

router.post("/", (req, res) => {
  const b = req.body || {};
  const { v, errors } = readFields(b);
  if (!v.title) errors.title = "Enter a title.";
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: fieldErrors(errors) });

  // List under a company only if the user is a member of it.
  let orgId = null;
  if (b.organizationId) {
    if (!orgRole(req.account.id, b.organizationId)) return fail(res, 400, "You are not a member of this company.");
    orgId = b.organizationId;
  }
  const org = orgId ? db.prepare("SELECT type FROM organizations WHERE id = ?").get(orgId) : null;
  const roles = db.prepare("SELECT role FROM user_roles WHERE user_id = ?").all(req.account.id).map((r) => r.role);
  const listedBy = org ? (org.type === "developer" ? "builder" : "agent") : roles.some((r) => ["agent", "broker"].includes(r)) ? "agent" : "owner";

  const id = nanoid();
  const slug = `${slugify(`${v.bhk ? `${v.bhk}-bhk-` : ""}${v.title}-${v.locality}-${v.city}`) || "property"}-${id.slice(0, 6).toLowerCase()}`;
  db.prepare(
    `INSERT INTO properties (id, title, location, city, price, type, status, region, slug, description, area, bedrooms, bathrooms,
       amenities, owner_user_id, organization_id, listed_by, purpose, category, bhk, balconies, furnishing, floor_no, total_floors,
       facing, carpet_area, super_area, plot_area, area_unit, price_negotiable, maintenance, deposit, possession, property_age,
       locality, address, pincode, latitude, longitude, video_url, moderation_status, created_by)
     VALUES (@id, @title, @location, @city, @price, @type, 'Draft', @region, @slug, @description, @area, @bhk, @bathrooms,
       @amenities, @owner, @org, @listedBy, @purpose, @category, @bhk, @balconies, @furnishing, @floor_no, @total_floors,
       @facing, @carpet_area, @super_area, @plot_area, @area_unit, @price_negotiable, @maintenance, @deposit, @possession, @property_age,
       @locality, @address, @pincode, @latitude, @longitude, @video_url, 'draft', @me)`
  ).run({
    ...v,
    id,
    slug,
    price: v.price ?? 0,
    location: location(v),
    area: v.carpet_area ?? v.super_area ?? v.plot_area ?? null,
    owner: orgId ? null : req.account.id,
    org: orgId,
    listedBy,
    me: req.account.id,
  });
  audit(req, "property.created", { entity: "property", entityId: id });
  res.status(201).json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(id), { owner: true }) });
});

function loadEditable(req, res, next) {
  const p = findPropertyFor(req.account.id, req.params.id);
  if (!p) return notFound(res, "Listing");
  if (!canEditProperty(req.account.id, p)) return fail(res, 403, "Only the listing owner or a company manager can change this listing.");
  req.property = p;
  next();
}

router.put("/:id", loadEditable, (req, res) => {
  const p = req.property;
  if (p.moderation_status === "pending") return fail(res, 409, "This listing is under review. Wait for the result before editing.");
  if (p.status === "Sold") return fail(res, 409, "Sold listings cannot be edited.");
  const { v, errors } = readFields(req.body || {}, p);
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: fieldErrors(errors) });
  // A change to a live or rejected listing must be reviewed again.
  const backToDraft = ["approved", "rejected"].includes(p.moderation_status);
  db.prepare(
    `UPDATE properties SET title=@title, location=@location, city=@city, price=@price, type=@type, region=@region,
       description=@description, area=@area, bedrooms=@bhk, bathrooms=@bathrooms, amenities=@amenities, purpose=@purpose,
       category=@category, bhk=@bhk, balconies=@balconies, furnishing=@furnishing, floor_no=@floor_no, total_floors=@total_floors,
       facing=@facing, carpet_area=@carpet_area, super_area=@super_area, plot_area=@plot_area, area_unit=@area_unit,
       price_negotiable=@price_negotiable, maintenance=@maintenance, deposit=@deposit, possession=@possession,
       property_age=@property_age, locality=@locality, address=@address, pincode=@pincode, latitude=@latitude,
       longitude=@longitude, video_url=@video_url,
       moderation_status = CASE WHEN @back THEN 'draft' ELSE moderation_status END,
       status = CASE WHEN @back THEN 'Draft' ELSE status END,
       updated_at=datetime('now') WHERE id=@id`
  ).run({
    ...v,
    id: p.id,
    price: v.price ?? 0,
    location: location(v),
    area: v.carpet_area ?? v.super_area ?? v.plot_area ?? null,
    back: backToDraft ? 1 : 0,
  });
  if (backToDraft) db.prepare("INSERT INTO moderation_events (property_id, actor_id, action, note) VALUES (?, ?, 'edited', 'Edited after review; hidden until submitted and approved again')").run(p.id, req.account.id);
  audit(req, "property.updated", { entity: "property", entityId: p.id });
  res.json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(p.id), { owner: true }), wentBackToDraft: backToDraft });
});

// Replaces the full media list in the given order (first photo is the cover).
router.put("/:id/media", loadEditable, (req, res) => {
  const p = req.property;
  if (p.moderation_status === "pending") return fail(res, 409, "This listing is under review. Wait for the result before editing.");
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const counts = { image: 0, floor_plan: 0, document: 0 };
  const clean = [];
  for (const it of items) {
    const kind = oneOf(it?.kind, ["image", "floor_plan", "document"], null);
    if (!kind || !uploadUrl.test(it.url || "")) return fail(res, 400, "One of the files is not valid. Upload it again.");
    if (kind === "image" && !it.url.endsWith(".webp")) return fail(res, 400, "Photos must be images.");
    if (++counts[kind] > MEDIA_MAX[kind]) return fail(res, 400, `Too many files of one type (max ${MEDIA_MAX[kind]}).`);
    clean.push({ kind, url: it.url, caption: str(it.caption, 120) });
  }
  const backToDraft = ["approved", "rejected"].includes(p.moderation_status);
  db.transaction(() => {
    db.prepare("DELETE FROM property_media WHERE property_id = ?").run(p.id);
    const ins = db.prepare("INSERT INTO property_media (id, property_id, kind, url, caption, sort_order) VALUES (?, ?, ?, ?, ?, ?)");
    clean.forEach((m, i) => ins.run(nanoid(), p.id, m.kind, m.url, m.caption, i));
    const cover = clean.find((m) => m.kind === "image")?.url || "";
    db.prepare(
      `UPDATE properties SET cover_url = ?, updated_at = datetime('now'),
         moderation_status = CASE WHEN ? THEN 'draft' ELSE moderation_status END,
         status = CASE WHEN ? THEN 'Draft' ELSE status END WHERE id = ?`
    ).run(cover, backToDraft ? 1 : 0, backToDraft ? 1 : 0, p.id);
  })();
  res.json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(p.id), { owner: true }), wentBackToDraft: backToDraft });
});

// ---------------------------------------------------------------- lifecycle

router.post("/:id/submit", loadEditable, (req, res) => {
  const p = req.property;
  if (!["draft", "changes_requested", "rejected"].includes(p.moderation_status)) {
    return fail(res, 409, p.moderation_status === "pending" ? "Already under review." : "This listing is already approved.");
  }
  const missing = missingForSubmit(p);
  if (missing.length) return fail(res, 400, "Some details are missing.", { missing });
  db.prepare(
    "UPDATE properties SET moderation_status = 'pending', submitted_at = datetime('now'), moderation_note = '', status = 'Draft', updated_at = datetime('now') WHERE id = ?"
  ).run(p.id);
  db.prepare("INSERT INTO moderation_events (property_id, actor_id, action) VALUES (?, ?, 'submitted')").run(p.id, req.account.id);
  audit(req, "property.submitted", { entity: "property", entityId: p.id });
  res.json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(p.id), { owner: true }) });
});

function setLive(req, res, { paused, sold }) {
  const p = req.property;
  if (p.moderation_status !== "approved") return fail(res, 409, "Only approved listings can be paused, resumed or marked sold.");
  if (sold) {
    db.prepare("UPDATE properties SET status = 'Sold', paused = 0, updated_at = datetime('now') WHERE id = ?").run(p.id);
  } else {
    if (p.status === "Sold") return fail(res, 409, "This listing is marked sold.");
    db.prepare("UPDATE properties SET paused = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(paused ? 1 : 0, paused ? "Draft" : "Active", p.id);
  }
  audit(req, sold ? "property.sold" : paused ? "property.paused" : "property.resumed", { entity: "property", entityId: p.id });
  res.json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(p.id), { owner: true }) });
}
router.post("/:id/pause", loadEditable, (req, res) => setLive(req, res, { paused: true }));
router.post("/:id/resume", loadEditable, (req, res) => setLive(req, res, { paused: false }));
router.post("/:id/mark-sold", loadEditable, (req, res) => setLive(req, res, { sold: true }));

router.post("/:id/duplicate", loadEditable, (req, res) => {
  const p = req.property;
  const id = nanoid();
  const slug = `${p.slug.replace(/-[a-z0-9_-]{6}$/i, "")}-${id.slice(0, 6).toLowerCase()}`;
  db.transaction(() => {
    const cols = db.prepare("PRAGMA table_info(properties)").all().map((c) => c.name);
    const copy = cols.filter((c) => !["id", "slug", "title", "status", "moderation_status", "moderation_note", "submitted_at", "approved_at", "paused", "views", "created_at", "updated_at", "deleted_at", "created_by"].includes(c));
    db.prepare(
      `INSERT INTO properties (id, slug, title, status, moderation_status, created_by, ${copy.join(", ")})
       SELECT ?, ?, ?, 'Draft', 'draft', ?, ${copy.join(", ")} FROM properties WHERE id = ?`
    ).run(id, slug, `${p.title} (copy)`.slice(0, 150), req.account.id, p.id);
    db.prepare(
      `INSERT INTO property_media (id, property_id, kind, url, caption, sort_order)
       SELECT lower(hex(randomblob(10))), ?, kind, url, caption, sort_order FROM property_media WHERE property_id = ?`
    ).run(id, p.id);
  })();
  audit(req, "property.duplicated", { entity: "property", entityId: id, meta: { from: p.id } });
  res.status(201).json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(id), { owner: true }) });
});

// Soft delete: hidden everywhere, kept for leads history and audit.
router.delete("/:id", loadEditable, (req, res) => {
  db.prepare("UPDATE properties SET deleted_at = datetime('now'), status = 'Draft', updated_at = datetime('now') WHERE id = ?").run(req.property.id);
  audit(req, "property.deleted", { entity: "property", entityId: req.property.id });
  res.json({ success: true });
});

export { memberships };
export default router;
