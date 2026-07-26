import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapSeoPage } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM seo_pages WHERE region = ? ORDER BY updated_at DESC").all(region)
    : db.prepare("SELECT * FROM seo_pages ORDER BY updated_at DESC").all();
  res.json({ data: rows.map(mapSeoPage) });
});

router.post("/", requireAuth, (req, res) => {
  const body = req.body || {};
  const region = normalizeRegion(body.region);
  if (!body.pageType || !body.slugPattern || !region) {
    return res.status(400).json({ error: "Page type, slug pattern, and region are required." });
  }

  const id = nanoid();
  db.prepare(`
    INSERT INTO seo_pages (
      id, page_type, region, slug_pattern,
      meta_title_template, meta_description_template, content_body_template
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    body.pageType,
    region,
    body.slugPattern,
    body.metaTitleTemplate || "",
    body.metaDescriptionTemplate || "",
    body.contentBodyTemplate || ""
  );

  const row = db.prepare("SELECT * FROM seo_pages WHERE id = ?").get(id);
  res.status(201).json({ data: mapSeoPage(row) });
});

router.put("/:id", requireAuth, (req, res) => {
  const existing = db.prepare("SELECT * FROM seo_pages WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "SEO template not found." });

  const body = req.body || {};
  const region = normalizeRegion(body.region) || existing.region;

  db.prepare(`
    UPDATE seo_pages SET
      page_type = ?, region = ?, slug_pattern = ?,
      meta_title_template = ?, meta_description_template = ?, content_body_template = ?,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    body.pageType ?? existing.page_type,
    region,
    body.slugPattern ?? existing.slug_pattern,
    body.metaTitleTemplate ?? existing.meta_title_template,
    body.metaDescriptionTemplate ?? existing.meta_description_template,
    body.contentBodyTemplate ?? existing.content_body_template,
    req.params.id
  );

  const row = db.prepare("SELECT * FROM seo_pages WHERE id = ?").get(req.params.id);
  res.json({ data: mapSeoPage(row) });
});

router.delete("/:id", requireAuth, (req, res) => {
  const result = db.prepare("DELETE FROM seo_pages WHERE id = ?").run(req.params.id);
  if (!result.changes) return res.status(404).json({ error: "SEO template not found." });
  res.json({ success: true });
});

export default router;
