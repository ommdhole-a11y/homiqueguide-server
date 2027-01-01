import { Router } from "express";
import { nanoid } from "nanoid";
import sanitizeHtml from "sanitize-html";
import db from "../db.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";
import { moveToTrash } from "../lib/trash.js";

// Blog posts, written and managed by staff in the admin panel.
// Public pages read only published posts (see the /public routes at the end).

export const BLOG_CATEGORIES = [
  { slug: "buying", name: "Buying" },
  { slug: "renting", name: "Renting" },
  { slug: "selling", name: "Selling" },
  { slug: "home-loans", name: "Home Loans" },
  { slug: "rera", name: "RERA" },
  { slug: "investment", name: "Investment" },
  { slug: "market-trends", name: "Market Trends" },
  { slug: "home-loan-finance", name: "Home Loan & Finance" },
];
// The UK and US blogs have their own topics (blog categories in those repos).
const UK_US_CATEGORIES = [
  { slug: "home-buying", name: "Home Buying" },
  { slug: "home-selling", name: "Home Selling" },
  { slug: "renting", name: "Renting" },
  { slug: "property-investing", name: "Property Investing" },
  { slug: "cost-of-living", name: "Cost of Living" },
  { slug: "moving-house", name: "Moving House" },
  { slug: "city-guides", name: "City Guides" },
  { slug: "mortgages", name: "Mortgages" },
  { slug: "property-laws-taxes", name: "Property Laws & Taxes" },
  { slug: "property-market", name: "Property Market" },
];
export const CATEGORIES_BY_REGION = { India: BLOG_CATEGORIES, UK: UK_US_CATEGORIES, US: UK_US_CATEGORIES };
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isImageUrl = (v) => !v || /^(\/uploads\/[A-Za-z0-9_./-]+|https:\/\/\S+)$/.test(v);

export const slugify = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);

// Staff write the article as simple HTML. Only the tags, attributes and link
// types listed here survive, so nothing in an article can run code.
const ARTICLE = {
  allowedTags: ["h2", "h3", "h4", "h5", "p", "br", "hr", "strong", "b", "em", "i", "u", "s", "small", "sub", "sup", "mark", "blockquote", "code", "pre",
    "ul", "ol", "li", "a", "img", "figure", "figcaption", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "div", "span", "section"],
  allowedAttributes: {
    "*": ["id", "class"], a: ["href", "title", "target", "rel"], img: ["src", "alt", "title", "width", "height", "loading"],
    th: ["colspan", "rowspan", "scope"], td: ["colspan", "rowspan"], ol: ["start"],
  },
  allowedSchemes: ["https", "http", "mailto", "tel"],
  allowedSchemesByTag: { img: ["https"] },
  allowProtocolRelative: false,
  transformTags: {
    h1: "h2", // the page title is the only h1
    a: (tagName, attribs) => ({ tagName, attribs: attribs.target === "_blank" ? { ...attribs, rel: [...new Set(`${attribs.rel || ""} noopener`.trim().split(/\s+/))].join(" ") } : attribs }),
  },
};
export const cleanHtml = (html) => sanitizeHtml(String(html || "").slice(0, 200000), ARTICLE).trim();

function readFaqs(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((f) => ({ q: String(f?.q || "").trim().slice(0, 300), a: String(f?.a || "").trim().slice(0, 2000) }))
    .filter((f) => f.q && f.a)
    .slice(0, 20);
}

export function mapPost(row, { withContent = true } = {}) {
  if (!row) return null;
  const post = {
    id: row.id,
    region: row.region,
    category: row.category,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    coverUrl: row.cover_url,
    coverAlt: row.cover_alt,
    author: row.author,
    metaTitle: row.meta_title,
    metaDescription: row.meta_description,
    status: row.status,
    date: row.published_at,
    updatedAt: row.updated_at,
    faqs: JSON.parse(row.faqs || "[]"),
    words: String(row.content || "").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length,
  };
  // Cleaned on the way out too: articles saved under older rules are still there.
  if (withContent) post.content = cleanHtml(row.content);
  return post;
}

function readBody(body, existing = {}) {
  const pick = (key, fallback = "") => (body[key] !== undefined ? body[key] : existing[key] ?? fallback);
  const title = String(pick("title")).trim().slice(0, 200);
  const data = {
    region: normalizeRegion(pick("region", "India")),
    category: String(pick("category")),
    slug: slugify(pick("slug") || title),
    title,
    excerpt: String(pick("excerpt")).trim().slice(0, 400),
    content: cleanHtml(pick("content")),
    coverUrl: String(pick("coverUrl")).trim(),
    // Alt text falls back to the title so a cover image is never without one.
    coverAlt: (String(pick("coverAlt")).trim() || (String(pick("coverUrl")).trim() ? String(pick("title")).trim() : "")).slice(0, 200),
    author: String(pick("author", "HomiqueGuide Editorial")).trim().slice(0, 80) || "HomiqueGuide Editorial",
    metaTitle: String(pick("metaTitle")).trim().slice(0, 120),
    metaDescription: String(pick("metaDescription")).trim().slice(0, 300),
    status: pick("status", "draft") === "published" ? "published" : "draft",
    date: String(pick("date") || new Date().toISOString().slice(0, 10)).slice(0, 10),
    faqs: readFaqs(pick("faqs", [])),
  };
  const fields = {};
  if (!data.region) fields.region = "Choose a region.";
  if (!CATEGORIES_BY_REGION[data.region]?.some((c) => c.slug === data.category)) fields.category = "Choose a category.";
  if (data.title.length < 5) fields.title = "Write a title (at least 5 characters).";
  if (!SLUG.test(data.slug)) fields.slug = "Use lowercase letters, numbers and hyphens.";
  if (!isImageUrl(data.coverUrl)) fields.coverUrl = "Upload a cover image.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) fields.date = "Use a date like 2026-12-14.";
  if (data.status === "published") {
    if (!data.excerpt) fields.excerpt = "Add a short summary before publishing.";
    if (data.content.replace(/<[^>]+>/g, "").trim().length < 50) fields.content = "Write the article before publishing.";
  }
  if (Object.keys(fields).length) return { error: "Please fix the highlighted fields.", fields };
  return { data };
}

const slugTaken = (region, slug, id = "") =>
  Boolean(db.prepare("SELECT 1 FROM blog_posts WHERE region = ? AND slug = ? AND id <> ?").get(region, slug, id));

const save = (id, d) =>
  db.prepare(`
    INSERT INTO blog_posts (id, region, category, slug, title, excerpt, content, cover_url, cover_alt, author,
      meta_title, meta_description, status, published_at, faqs)
    VALUES (@id, @region, @category, @slug, @title, @excerpt, @content, @coverUrl, @coverAlt, @author,
      @metaTitle, @metaDescription, @status, @date, @faqs)
    ON CONFLICT(id) DO UPDATE SET region = @region, category = @category, slug = @slug, title = @title,
      excerpt = @excerpt, content = @content, cover_url = @coverUrl, cover_alt = @coverAlt, author = @author,
      meta_title = @metaTitle, meta_description = @metaDescription, status = @status, published_at = @date,
      faqs = @faqs, updated_at = datetime('now')
  `).run({ ...d, id, faqs: JSON.stringify(d.faqs) });

const router = Router();

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM blog_posts WHERE region = ? ORDER BY published_at DESC, created_at DESC").all(region)
    : db.prepare("SELECT * FROM blog_posts ORDER BY published_at DESC, created_at DESC").all();
  res.json({ data: rows.map((r) => mapPost(r, { withContent: false })), categories: CATEGORIES_BY_REGION[region] || BLOG_CATEGORIES, categoriesByRegion: CATEGORIES_BY_REGION });
});

router.get("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM blog_posts WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Post not found." });
  res.json({ data: mapPost(row), categories: CATEGORIES_BY_REGION[row.region] || BLOG_CATEGORIES, categoriesByRegion: CATEGORIES_BY_REGION });
});

router.post("/", requireAuth, (req, res) => {
  const { data, error, fields } = readBody(req.body || {});
  if (error) return res.status(400).json({ error, fields });
  if (slugTaken(data.region, data.slug)) return res.status(409).json({ error: "Another post already uses this URL.", fields: { slug: "Already used. Change it." } });
  const id = nanoid();
  save(id, data);
  res.status(201).json({ data: mapPost(db.prepare("SELECT * FROM blog_posts WHERE id = ?").get(id)) });
});

router.put("/:id", requireAuth, (req, res) => {
  const row = db.prepare("SELECT * FROM blog_posts WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "Post not found." });
  const { data, error, fields } = readBody(req.body || {}, mapPost(row));
  if (error) return res.status(400).json({ error, fields });
  if (slugTaken(data.region, data.slug, row.id)) return res.status(409).json({ error: "Another post already uses this URL.", fields: { slug: "Already used. Change it." } });
  save(row.id, data);
  res.json({ data: mapPost(db.prepare("SELECT * FROM blog_posts WHERE id = ?").get(row.id)) });
});

router.delete("/:id", requireAuth, (req, res) => {
  if (!moveToTrash("blog_posts", req.params.id, req.user.id)) return res.status(404).json({ error: "Post not found." });
  res.status(204).end();
});

export default router;

// ---- Public (published posts only) ----
export function publicPostList(region) {
  return db
    .prepare("SELECT * FROM blog_posts WHERE region = ? AND status = 'published' ORDER BY published_at DESC, created_at DESC")
    .all(region)
    .map((r) => mapPost(r, { withContent: false }));
}
export function publicPost(region, category, slug) {
  return mapPost(
    db.prepare("SELECT * FROM blog_posts WHERE region = ? AND category = ? AND slug = ? AND status = 'published'").get(region, category, slug)
  );
}
