import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapBanner } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";
import { deleteUploadIfUnused } from "./uploads.js";

const router = Router();

// "hero" is the default slider; the others are the backgrounds shown when a
// visitor picks that tab in the homepage search box.
export const BANNER_PLACEMENTS = [
  "hero",
  "buy",
  "rent",
  "new-launch",
  "commercial",
  "plots",
  "projects",
  "post-property",
  // Homepage sections below the hero
  "showcase",
  "card-buy",
  "card-rent",
  "card-commercial",
  "card-list",
];

const isImageUrl = (v) => /^(\/uploads\/[A-Za-z0-9_.-]+|https:\/\/\S+)$/.test(v || "");
const isLink = (v) => !v || /^(\/[^\s]*|https?:\/\/\S+)$/.test(v);

function readBody(body, existing = {}) {
  const pick = (key, fallback = "") => (body[key] !== undefined ? body[key] : existing[key] ?? fallback);
  const data = {
    region: normalizeRegion(pick("region")),
    placement: String(pick("placement", "hero")),
    imageUrl: String(pick("imageUrl")).trim(),
    mobileImageUrl: String(pick("mobileImageUrl")).trim(),
    title: String(pick("title")).slice(0, 160),
    subtitle: String(pick("subtitle")).slice(0, 300),
    linkUrl: String(pick("linkUrl")).trim(),
    linkLabel: String(pick("linkLabel")).slice(0, 40),
    sortOrder: Number.parseInt(pick("sortOrder", 0), 10) || 0,
    active: pick("active", true) ? 1 : 0,
  };
  if (!data.region) return { error: "Region must be India, UK, or US." };
  if (!BANNER_PLACEMENTS.includes(data.placement)) return { error: "Unknown placement." };
  if (!isImageUrl(data.imageUrl)) return { error: "A desktop image is required." };
  if (data.mobileImageUrl && !isImageUrl(data.mobileImageUrl)) return { error: "Invalid mobile image." };
  if (!isLink(data.linkUrl)) return { error: "Link must start with / or http(s)://." };
  return { data };
}

const urlInUse = (url) =>
  Boolean(db.prepare("SELECT 1 FROM banners WHERE image_url = ? OR mobile_image_url = ? LIMIT 1").get(url, url));

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM banners WHERE region = ? ORDER BY placement, sort_order, created_at").all(region)
    : db.prepare("SELECT * FROM banners ORDER BY region, placement, sort_order, created_at").all();
  res.json({ data: rows.map(mapBanner), placements: BANNER_PLACEMENTS });
});

router.post("/", requireAuth, (req, res) => {
  const { data, error } = readBody(req.body || {});
  if (error) return res.status(400).json({ error });
  const id = nanoid();
  db.prepare(`
    INSERT INTO banners (id, region, placement, image_url, mobile_image_url, title, subtitle, link_url, link_label, sort_order, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, data.region, data.placement, data.imageUrl, data.mobileImageUrl, data.title, data.subtitle,
    data.linkUrl, data.linkLabel, data.sortOrder, data.active);
  res.status(201).json({ data: mapBanner(db.prepare("SELECT * FROM banners WHERE id = ?").get(id)) });
});

router.put("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM banners WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Banner not found." });
  const before = mapBanner(row);
  const { data, error } = readBody(req.body || {}, before);
  if (error) return res.status(400).json({ error });
  db.prepare(`
    UPDATE banners SET region = ?, placement = ?, image_url = ?, mobile_image_url = ?, title = ?, subtitle = ?,
      link_url = ?, link_label = ?, sort_order = ?, active = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(data.region, data.placement, data.imageUrl, data.mobileImageUrl, data.title, data.subtitle,
    data.linkUrl, data.linkLabel, data.sortOrder, data.active, req.params.id);
  for (const old of [before.imageUrl, before.mobileImageUrl]) {
    if (old && old !== data.imageUrl && old !== data.mobileImageUrl) deleteUploadIfUnused(old, urlInUse);
  }
  res.json({ data: mapBanner(db.prepare("SELECT * FROM banners WHERE id = ?").get(req.params.id)) });
});

router.delete("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM banners WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Banner not found." });
  db.prepare("DELETE FROM banners WHERE id = ?").run(req.params.id);
  deleteUploadIfUnused(row.image_url, urlInUse);
  deleteUploadIfUnused(row.mobile_image_url, urlInUse);
  res.json({ success: true });
});

export default router;
