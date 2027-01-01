import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapProperties, mapProperty } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";
import { moveToTrash } from "../lib/trash.js";

const router = Router();

function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM properties WHERE region = ? AND deleted_at IS NULL ORDER BY updated_at DESC").all(region)
    : db.prepare("SELECT * FROM properties WHERE deleted_at IS NULL ORDER BY updated_at DESC").all();
  res.json({ data: mapProperties(rows) });
});

router.get("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM properties WHERE id = ? AND deleted_at IS NULL").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Property not found." });
  res.json({ data: mapProperty(row) });
});

router.post("/", requireAuth, (req, res) => {
  const body = req.body || {};
  const region = normalizeRegion(body.region);
  if (!body.title || !region) {
    return res.status(400).json({ error: "Title and region are required." });
  }

  const id = nanoid();
  const slug = body.slug?.trim() || slugify(body.title);
  const amenities = Array.isArray(body.amenities)
    ? body.amenities
    : typeof body.amenities === "string" && body.amenities
      ? body.amenities.split(",").map((s) => s.trim()).filter(Boolean)
      : [];

  try {
    db.prepare(`
      INSERT INTO properties (
        id, title, location, city, price, type, status, region, slug,
        meta_title, meta_description, description, area, bedrooms, bathrooms, amenities
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      body.title,
      body.location || "",
      body.city || body.location?.split(",")[0]?.trim() || "",
      Number(body.price) || 0,
      body.type || "Apartment",
      body.status || "Draft",
      region,
      slug,
      body.metaTitle || "",
      body.metaDescription || "",
      body.description || "",
      body.area != null && body.area !== "" ? Number(body.area) : null,
      body.bedrooms != null && body.bedrooms !== "" ? Number(body.bedrooms) : null,
      body.bathrooms != null && body.bathrooms !== "" ? Number(body.bathrooms) : null,
      JSON.stringify(amenities)
    );
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) {
      return res.status(409).json({ error: "A property with this slug already exists in this region." });
    }
    throw err;
  }

  const row = db.prepare("SELECT * FROM properties WHERE id = ?").get(id);
  res.status(201).json({ data: mapProperty(row) });
});

router.put("/:id", requireAuth, (req, res) => {
  const existing = db.prepare("SELECT * FROM properties WHERE id = ? AND deleted_at IS NULL").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "Property not found." });

  const body = req.body || {};
  const region = normalizeRegion(body.region) || existing.region;
  const amenities = Array.isArray(body.amenities)
    ? body.amenities
    : typeof body.amenities === "string" && body.amenities
      ? body.amenities.split(",").map((s) => s.trim()).filter(Boolean)
      : JSON.parse(existing.amenities || "[]");

  try {
    db.prepare(`
      UPDATE properties SET
        title = ?, location = ?, city = ?, price = ?, type = ?, status = ?, region = ?, slug = ?,
        meta_title = ?, meta_description = ?, description = ?, area = ?, bedrooms = ?, bathrooms = ?,
        amenities = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      body.title ?? existing.title,
      body.location ?? existing.location,
      body.city ?? existing.city,
      body.price != null ? Number(body.price) : existing.price,
      body.type ?? existing.type,
      body.status ?? existing.status,
      region,
      body.slug ?? existing.slug,
      body.metaTitle ?? existing.meta_title,
      body.metaDescription ?? existing.meta_description,
      body.description ?? existing.description,
      body.area != null && body.area !== "" ? Number(body.area) : existing.area,
      body.bedrooms != null && body.bedrooms !== "" ? Number(body.bedrooms) : existing.bedrooms,
      body.bathrooms != null && body.bathrooms !== "" ? Number(body.bathrooms) : existing.bathrooms,
      JSON.stringify(amenities),
      req.params.id
    );
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) {
      return res.status(409).json({ error: "A property with this slug already exists in this region." });
    }
    throw err;
  }

  const row = db.prepare("SELECT * FROM properties WHERE id = ?").get(req.params.id);
  res.json({ data: mapProperty(row) });
});

router.delete("/:id", requireAuth, (req, res) => {
  if (!moveToTrash("properties", req.params.id, req.user.id)) return res.status(404).json({ error: "Property not found." });
  res.json({ success: true });
});

export default router;
