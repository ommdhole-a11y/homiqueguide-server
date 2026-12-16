import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";
import { cleanHtml, slugify } from "./blog.js";

// News & Insights: short, dated news stories, kept separate from the blog
// (which holds evergreen guides). Staff manage both in the admin panel.
// Every story names its source so readers can check the original.

export const NEWS_CATEGORIES = [
  { slug: "market", name: "Market & Prices" },
  { slug: "rates", name: "Rates & Loans" },
  { slug: "policy", name: "Policy & Tax" },
  { slug: "rentals", name: "Renting" },
  { slug: "development", name: "Development & Infrastructure" },
];
const CATEGORY_SLUGS = NEWS_CATEGORIES.map((c) => c.slug);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isImageUrl = (v) => !v || /^(\/uploads\/[A-Za-z0-9_./-]+|https:\/\/\S+)$/.test(v);
const isLink = (v) => !v || /^https:\/\/\S+$/.test(v);

function readPoints(list) {
  if (!Array.isArray(list)) return [];
  return list.map((p) => String(p || "").trim().slice(0, 300)).filter(Boolean).slice(0, 8);
}

export function mapNews(row, { withContent = true } = {}) {
  if (!row) return null;
  const item = {
    id: row.id,
    region: row.region,
    category: row.category,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    keyPoints: JSON.parse(row.key_points || "[]"),
    coverUrl: row.cover_url,
    coverAlt: row.cover_alt,
    author: row.author,
    sourceName: row.source_name,
    sourceUrl: row.source_url,
    breaking: Boolean(row.breaking),
    featured: Boolean(row.featured),
    metaTitle: row.meta_title,
    metaDescription: row.meta_description,
    status: row.status,
    date: row.published_at,
    updatedAt: row.updated_at,
    words: String(row.content || "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length,
  };
  if (withContent) item.content = row.content;
  return item;
}

function readBody(body, existing = {}) {
  const pick = (key, fallback = "") => (body[key] !== undefined ? body[key] : existing[key] ?? fallback);
  const title = String(pick("title")).trim().slice(0, 200);
  const coverUrl = String(pick("coverUrl")).trim();
  const data = {
    region: normalizeRegion(pick("region", "India")),
    category: String(pick("category")),
    slug: slugify(pick("slug") || title),
    title,
    excerpt: String(pick("excerpt")).trim().slice(0, 400),
    keyPoints: readPoints(pick("keyPoints", [])),
    content: cleanHtml(pick("content")),
    coverUrl,
    coverAlt: (String(pick("coverAlt")).trim() || (coverUrl ? title : "")).slice(0, 200),
    author: String(pick("author", "HomiqueGuide News Desk")).trim().slice(0, 80) || "HomiqueGuide News Desk",
    sourceName: String(pick("sourceName")).trim().slice(0, 120),
    sourceUrl: String(pick("sourceUrl")).trim().slice(0, 500),
    breaking: pick("breaking", false) === true || pick("breaking", false) === "true" ? 1 : 0,
    featured: pick("featured", false) === true || pick("featured", false) === "true" ? 1 : 0,
    metaTitle: String(pick("metaTitle")).trim().slice(0, 120),
    metaDescription: String(pick("metaDescription")).trim().slice(0, 300),
    status: pick("status", "draft") === "published" ? "published" : "draft",
    date: String(pick("date") || new Date().toISOString().slice(0, 10)).slice(0, 10),
  };
  const fields = {};
  if (!data.region) fields.region = "Choose a region.";
  if (!CATEGORY_SLUGS.includes(data.category)) fields.category = "Choose a category.";
  if (data.title.length < 5) fields.title = "Write a headline (at least 5 characters).";
  if (!SLUG.test(data.slug)) fields.slug = "Use lowercase letters, numbers and hyphens.";
  if (!isImageUrl(data.coverUrl)) fields.coverUrl = "Upload a cover image.";
  if (!isLink(data.sourceUrl)) fields.sourceUrl = "Use a full link starting with https://";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) fields.date = "Use a date like 2026-12-14.";
  if (data.status === "published") {
    if (!data.excerpt) fields.excerpt = "Add a one-line summary before publishing.";
    if (data.content.replace(/<[^>]+>/g, "").trim().length < 50) fields.content = "Write the story before publishing.";
    if (!data.sourceName) fields.sourceName = "Name the source of this news before publishing.";
  }
  if (Object.keys(fields).length) return { error: "Please fix the highlighted fields.", fields };
  return { data };
}

const slugTaken = (region, slug, id = "") =>
  Boolean(db.prepare("SELECT 1 FROM news_posts WHERE region = ? AND slug = ? AND id <> ?").get(region, slug, id));

export function saveNews(id, d) {
  db.prepare(`
    INSERT INTO news_posts (id, region, category, slug, title, excerpt, key_points, content, cover_url, cover_alt,
      author, source_name, source_url, breaking, featured, meta_title, meta_description, status, published_at)
    VALUES (@id, @region, @category, @slug, @title, @excerpt, @keyPoints, @content, @coverUrl, @coverAlt,
      @author, @sourceName, @sourceUrl, @breaking, @featured, @metaTitle, @metaDescription, @status, @date)
    ON CONFLICT(id) DO UPDATE SET region = @region, category = @category, slug = @slug, title = @title,
      excerpt = @excerpt, key_points = @keyPoints, content = @content, cover_url = @coverUrl, cover_alt = @coverAlt,
      author = @author, source_name = @sourceName, source_url = @sourceUrl, breaking = @breaking, featured = @featured,
      meta_title = @metaTitle, meta_description = @metaDescription, status = @status, published_at = @date,
      updated_at = datetime('now')
  `).run({ ...d, id, keyPoints: JSON.stringify(d.keyPoints) });
  // One lead story per region: featuring a story un-features the others.
  if (d.featured) db.prepare("UPDATE news_posts SET featured = 0 WHERE region = ? AND id <> ?").run(d.region, id);
}

const router = Router();

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM news_posts WHERE region = ? ORDER BY published_at DESC, created_at DESC").all(region)
    : db.prepare("SELECT * FROM news_posts ORDER BY published_at DESC, created_at DESC").all();
  res.json({ data: rows.map((r) => mapNews(r, { withContent: false })), categories: NEWS_CATEGORIES });
});

router.get("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM news_posts WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Story not found." });
  res.json({ data: mapNews(row), categories: NEWS_CATEGORIES });
});

router.post("/", requireAuth, (req, res) => {
  const { data, error, fields } = readBody(req.body || {});
  if (error) return res.status(400).json({ error, fields });
  if (slugTaken(data.region, data.slug)) return res.status(409).json({ error: "Another story already uses this URL.", fields: { slug: "Already used. Change it." } });
  const id = nanoid();
  saveNews(id, data);
  res.status(201).json({ data: mapNews(db.prepare("SELECT * FROM news_posts WHERE id = ?").get(id)) });
});

router.put("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM news_posts WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Story not found." });
  const { data, error, fields } = readBody(req.body || {}, mapNews(row));
  if (error) return res.status(400).json({ error, fields });
  if (slugTaken(data.region, data.slug, row.id)) return res.status(409).json({ error: "Another story already uses this URL.", fields: { slug: "Already used. Change it." } });
  saveNews(row.id, data);
  res.json({ data: mapNews(db.prepare("SELECT * FROM news_posts WHERE id = ?").get(row.id)) });
});

// Copy a story to another site (India, UK or US) as a draft, so the editor
// there can adapt it before publishing. The copy never takes the lead slot.
router.post("/:id/copy", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM news_posts WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Story not found." });
  const region = normalizeRegion(req.body?.region);
  if (!region) return res.status(400).json({ error: "Choose India, UK or US.", fields: { region: "Choose a region." } });
  const src = mapNews(row);
  let slug = src.slug;
  for (let n = 2; slugTaken(region, slug); n++) slug = `${src.slug}-${n}`;
  const id = nanoid();
  const { data, error, fields } = readBody({ ...src, region, slug, status: "draft", featured: false, breaking: false });
  if (error) return res.status(400).json({ error, fields });
  saveNews(id, data);
  res.status(201).json({ data: mapNews(db.prepare("SELECT * FROM news_posts WHERE id = ?").get(id)) });
});

router.delete("/:id", requireAuth, (req, res) => {
  const r = db.prepare("DELETE FROM news_posts WHERE id = ?").run(req.params.id);
  if (!r.changes) return res.status(404).json({ error: "Story not found." });
  res.status(204).end();
});

export default router;

// ---- Public (published stories only) ----
export function publicNewsList(region) {
  return db
    .prepare("SELECT * FROM news_posts WHERE region = ? AND status = 'published' ORDER BY published_at DESC, created_at DESC")
    .all(region)
    .map((r) => mapNews(r, { withContent: false }));
}
export function publicNews(region, slug) {
  return mapNews(db.prepare("SELECT * FROM news_posts WHERE region = ? AND slug = ? AND status = 'published'").get(region, slug));
}
