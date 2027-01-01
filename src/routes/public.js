import { Router } from "express";
import { builderOf } from "../lib/builders.js";
import db from "../db.js";
import { mapProperties, mapProperty, mapFaq, mapSeoPage, mapSettings, mapBanner } from "../mappers.js";
import { normalizeRegion } from "../middleware/auth.js";
import { createLead } from "./leads.js";
import crypto from "crypto";
import { nanoid } from "nanoid";
import { rateLimit, clientIp, userAgent, audit } from "../lib/security.js";
import { normalizeEmail, normalizePhone, cleanString } from "../lib/validate.js";
import { loadAccount, requireAccount } from "../lib/accounts.js";
import { createListingLead } from "../lib/leads.js";
import { listingContact } from "../lib/listingContact.js";
import { optedIn, sawProperty } from "../lib/waCampaign.js";
import { shareImage } from "../lib/shareImage.js";
import { notify } from "../lib/notify.js";
import { refreshListing } from "../lib/trust/index.js";
import { publicPostList, publicPost, CATEGORIES_BY_REGION } from "./blog.js";
import { withoutSample, isSampleFaq, isSampleSeo } from "../lib/demoText.js";
import { publicNewsList, publicNews, NEWS_CATEGORIES } from "./news.js";

const router = Router();

function requireRegion(req, res, next) {
  const region = normalizeRegion(req.params.region);
  if (!region) {
    return res.status(400).json({ error: "Region must be India, UK, or US." });
  }
  req.region = region;
  next();
}

// Live listings only. Everything by default; ?limit=20&page=2 gives one page.
router.get("/:region/properties", requireRegion, (req, res) => {
  const from = "FROM properties WHERE region = ? AND status = 'Active' AND deleted_at IS NULL";
  const total = db.prepare(`SELECT COUNT(*) AS n ${from}`).get(req.region).n;
  const limit = req.query.limit === undefined ? -1 : Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 20));
  const page = Math.min(1e6, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  const rows = db
    .prepare(`SELECT * ${from} ORDER BY (featured_until IS NOT NULL AND featured_until > strftime('%Y-%m-%dT%H:%M:%fZ','now')) DESC, updated_at DESC, id LIMIT ? OFFSET ?`)
    .all(req.region, limit, limit < 0 ? 0 : (page - 1) * limit);
  res.json({ data: mapProperties(rows), total, ...(limit < 0 ? {} : { page, limit }) });
});

router.get("/:region/properties/:slug", requireRegion, (req, res) => {
  const row = db
    .prepare(
      "SELECT * FROM properties WHERE region = ? AND slug = ? AND status IN ('Active', 'Pending', 'Sold') AND deleted_at IS NULL"
    )
    .get(req.region, req.params.slug);
  if (!row) return res.status(404).json({ error: "Property not found." });
  const b = builderOf(row);
  res.json({ data: { ...mapProperty(row), builderSlug: b?.slug || "", builderPageName: b?.name || "", builderLogo: b?.logo_url || "" } });
});

router.get("/:region/faqs", requireRegion, (req, res) => {
  const rows = db
    .prepare("SELECT * FROM faqs WHERE region = ? ORDER BY category, question")
    .all(req.region);
  res.json({ data: rows.filter((r) => !isSampleFaq(r)).map(mapFaq) });
});

// Active banners grouped by placement: { hero: [...], buy: [...], ... }
router.get("/:region/banners", requireRegion, (req, res) => {
  const rows = db
    .prepare("SELECT * FROM banners WHERE region = ? AND active = 1 ORDER BY sort_order, created_at")
    .all(req.region);
  const grouped = {};
  for (const b of rows.map(mapBanner)) {
    const { id, imageUrl, mobileImageUrl, title, subtitle, linkUrl, linkLabel } = b;
    (grouped[b.placement] ||= []).push({ id, imageUrl, mobileImageUrl, title, subtitle, linkUrl, linkLabel });
  }
  res.json({ data: grouped });
});

router.get("/:region/seo-pages", requireRegion, (req, res) => {
  const rows = db
    .prepare("SELECT * FROM seo_pages WHERE region = ? ORDER BY page_type, updated_at DESC")
    .all(req.region);
  res.json({ data: rows.filter((r) => !isSampleSeo(r)).map(mapSeoPage) });
});

router.get("/:region/settings", requireRegion, (req, res) => {
  const row = db.prepare("SELECT * FROM settings WHERE region = ?").get(req.region);
  if (!row) return res.status(404).json({ error: "Settings not found." });
  const data = mapSettings(row);
  for (const key of ["email", "phone", "address"]) data[key] = withoutSample(data[key]);
  res.json({ data });
});

const limitLead = rateLimit({ name: "public-lead", limit: 20, windowMs: 60 * 60_000 });
router.post("/:region/leads", requireRegion, limitLead, (req, res) => {
  const body = req.body || {};
  if (body.website) return res.status(201).json({ message: "Lead submitted successfully." }); // honeypot
  const typed = (v) => (typeof v === "string" ? v : "");
  const subject = typed(body.subject).toLowerCase();
  let interest = body.interest;
  if (!interest) {
    if (subject.includes("sell")) interest = "selling";
    else if (subject.includes("rent")) interest = "renting";
    else if (subject.includes("invest") || subject.includes("partner")) interest = "investing";
    else interest = "buying";
  }

  const result = createLead({
    name: body.name,
    email: body.email,
    phone: body.phone,
    interest,
    region: req.region,
    message: [typed(body.subject) && typed(body.message) ? `Subject: ${typed(body.subject).slice(0, 150)}` : "", typed(body.message) || typed(body.subject)].filter(Boolean).join("\n"),
    source: body.source === "dealers" ? "dealers" : "contact", // the two forms on the websites
  });

  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error, fields: result.fields });
  }

  res.status(201).json({ data: result.data, message: "Lead submitted successfully." });
});

// ---------------------------------------------------------------- listing engagement (Phase 4)

const limitEnquiry = rateLimit({ name: "public-enquiry", limit: 10, windowMs: 60 * 60_000 });
const limitView = rateLimit({ name: "public-view", limit: 120, windowMs: 60 * 60_000 });
const limitContact = rateLimit({ name: "public-contact", limit: 30, windowMs: 60 * 60_000 });
const limitReport = rateLimit({ name: "public-report", limit: 5, windowMs: 60 * 60_000 });

function liveListing(region, slug) {
  return db
    .prepare("SELECT * FROM properties WHERE region = ? AND slug = ? AND status = 'Active' AND deleted_at IS NULL AND paused = 0")
    .get(region, slug);
}

// One count per visitor per listing per day for share / WhatsApp / call clicks.
const EVENT_COLUMN = { share: "shares", whatsapp: "whatsapp_clicks", call: "call_clicks" };
function countEvent(req, property, kind) {
  const col = EVENT_COLUMN[kind];
  if (!col) return;
  const day = new Date().toISOString().slice(0, 10);
  const visitor = crypto.createHash("sha256").update(`${clientIp(req)}|${userAgent(req)}|${day}`).digest("hex").slice(0, 32);
  const r = db.prepare("INSERT OR IGNORE INTO property_events (property_id, kind, day, visitor_hash) VALUES (?, ?, ?, ?)").run(property.id, kind, day, visitor);
  if (r.changes) db.prepare(`UPDATE properties SET ${col} = ${col} + 1 WHERE id = ?`).run(property.id);
}

// Enquiry / site-visit request from a property page. The lead goes to the
// listing's owner or company; the visitor's phone is never shown publicly.
router.post("/:region/properties/:slug/enquiry", requireRegion, limitEnquiry, loadAccount, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(404).json({ error: "This listing is no longer available." });
  const b = req.body || {};
  if (b.website) return res.status(201).json({ message: "Thanks! The owner will contact you soon." }); // honeypot
  const name = cleanString(b.name, 80);
  const phone = normalizePhone(b.phone);
  const email = b.email ? normalizeEmail(b.email) : "";
  const errors = {};
  if (name.length < 2) errors.name = "Enter your name.";
  if (!phone) errors.phone = "Enter a valid mobile number.";
  if (b.email && !email) errors.email = "Enter a valid email.";
  if (b.consent !== true) errors.consent = "Please agree to be contacted about this property.";
  if (Object.keys(errors).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: errors });

  const wantsVisit = Boolean(b.wantsVisit);
  const when = b.preferredDate && Number.isFinite(Date.parse(b.preferredDate)) ? new Date(b.preferredDate).toISOString().slice(0, 10) : "";
  const message = [cleanString(b.message, 1000), wantsVisit ? `Requested a site visit${when ? ` on ${when}` : ""}.` : ""].filter(Boolean).join(" ");
  const { lead, duplicate } = createListingLead({
    property,
    name,
    email,
    phone,
    message,
    source: wantsVisit ? "site_visit_request" : "property_enquiry",
    buyerUserId: req.account?.id || null,
    region: req.region,
    interest: property.purpose === "rent" ? "renting" : "buying",
  });
  audit(req, "lead.enquiry", { actorId: req.account?.id || null, entity: "lead", entityId: lead.id, meta: { property: property.id, duplicate } });
  res.status(201).json({ message: "Thanks! Your enquiry was sent. The owner or agent will contact you soon." });
});

// Call / WhatsApp: hands out the lister's number after the buyer leaves their
// own name and mobile (or is signed in with a phone on file), and records it as
// a lead so the lister sees who reached out.
router.post("/:region/properties/:slug/contact", requireRegion, limitContact, loadAccount, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(404).json({ error: "This listing is no longer available." });
  const b = req.body || {};
  const channel = b.channel === "whatsapp" ? "whatsapp" : "call";
  // WhatsApp opens straight away: the lister sees the buyer's number in the
  // chat itself. Only the click is counted, plus a lead if the buyer is
  // signed in with a mobile on file.
  if (channel === "whatsapp" && !b.name && !b.phone) {
    const contact = listingContact(property);
    if (!contact.phone) return res.status(409).json({ error: "The lister has not added a phone number. Send an enquiry instead." });
    const accPhone = normalizePhone(req.account?.phone);
    if (req.account && accPhone && (req.account.name || "").length >= 2) {
      createListingLead({
        property,
        name: req.account.name,
        email: req.account.email || "",
        phone: accPhone,
        message: "Opened WhatsApp chat from the property page.",
        source: "whatsapp_click",
        buyerUserId: req.account.id,
        region: req.region,
        interest: property.purpose === "rent" ? "renting" : "buying",
      });
    }
    countEvent(req, property, "whatsapp");
    return res.json({ data: contact });
  }
  const name = cleanString(b.name, 80) || req.account?.name || "";
  const phone = normalizePhone(b.phone) || (b.phone ? null : normalizePhone(req.account?.phone)) || null;
  const errors = {};
  if (name.length < 2) errors.name = "Enter your name.";
  if (!phone) errors.phone = "Enter a valid mobile number.";
  if (b.consent !== true && !req.account) errors.consent = "Please agree to share your details with the lister.";
  if (Object.keys(errors).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: errors });

  const contact = listingContact(property);
  if (!contact.phone) return res.status(409).json({ error: "The lister has not added a phone number. Send an enquiry instead." });
  const { lead, duplicate } = createListingLead({
    property,
    name,
    email: req.account?.email || "",
    phone,
    message: channel === "whatsapp" ? "Opened WhatsApp chat from the property page." : "Viewed the phone number to call.",
    source: channel === "whatsapp" ? "whatsapp_click" : "call_click",
    buyerUserId: req.account?.id || null,
    region: req.region,
    interest: property.purpose === "rent" ? "renting" : "buying",
  });
  countEvent(req, property, channel);
  audit(req, "lead.contact", { actorId: req.account?.id || null, entity: "lead", entityId: lead.id, meta: { property: property.id, channel, duplicate } });
  res.json({ data: contact });
});

// 1200x630 JPEG of the cover photo for link previews (WhatsApp, Facebook, X).
router.get("/:region/properties/:slug/share.jpg", requireRegion, async (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(404).end();
  const jpg = await shareImage(property).catch(() => null);
  if (!jpg) return res.status(404).end();
  res.set({ "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400" }).send(jpg);
});

// Counts one view per visitor per listing per day (no cookies, hashed IP+UA).
router.post("/:region/properties/:slug/view", requireRegion, limitView, loadAccount, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(204).end();
  const day = new Date().toISOString().slice(0, 10);
  const visitor = crypto.createHash("sha256").update(`${clientIp(req)}|${userAgent(req)}|${day}`).digest("hex").slice(0, 32);
  const r = db.prepare("INSERT OR IGNORE INTO property_views (property_id, day, visitor_hash) VALUES (?, ?, ?)").run(property.id, day, visitor);
  if (r.changes) db.prepare("UPDATE properties SET views = views + 1 WHERE id = ?").run(property.id);
  // Only for members who asked for WhatsApp updates: used to suggest homes nearby.
  if (req.region === "India" && optedIn(req.account?.phone) && ![property.owner_user_id, property.created_by].includes(req.account.id)) sawProperty(req.account.id, property.id);
  res.status(204).end();
});

// Share button on a property page (native share, WhatsApp, copy link...).
router.post("/:region/properties/:slug/share", requireRegion, limitView, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (property) countEvent(req, property, "share");
  res.status(204).end();
});

const REPORT_REASONS = ["wrong_details", "already_sold", "fake_listing", "wrong_price", "spam", "other"];
router.post("/:region/properties/:slug/report", requireRegion, limitReport, loadAccount, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(404).json({ error: "Listing not found." });
  const reason = String(req.body?.reason || "");
  if (!REPORT_REASONS.includes(reason)) return res.status(400).json({ error: "Choose a reason." });
  // One report per person counts, so nobody can hide a listing alone.
  const reporter = crypto.createHash("sha256").update(clientIp(req)).digest("hex").slice(0, 32);
  const again = db.prepare("SELECT 1 FROM property_reports WHERE property_id = ? AND status = 'open' AND (reporter_hash = ? OR reporter_user_id = ?)").get(property.id, reporter, req.account?.id || "");
  if (again) return res.status(201).json({ message: "Thanks. Our team will review this listing." });
  db.prepare("INSERT INTO property_reports (id, property_id, reporter_user_id, reason, details, reporter_hash) VALUES (?, ?, ?, ?, ?, ?)").run(
    nanoid(), property.id, req.account?.id || null, reason, cleanString(req.body?.details, 1000), reporter
  );
  // Anyone can report, and staff see every report. Only members with a proved
  // email or phone and a week-old account can hide a listing together, so a
  // rival cannot take one down with three phones or three new accounts.
  const trusted = db.prepare(`SELECT COUNT(DISTINCT r.reporter_user_id) n FROM property_reports r JOIN users u ON u.id = r.reporter_user_id
    WHERE r.property_id = ? AND r.status = 'open' AND u.status = 'active' AND u.deleted_at IS NULL
      AND (u.email_verified = 1 OR u.phone_verified = 1) AND u.created_at <= datetime('now', '-7 days')`).get(property.id).n;
  if (trusted >= 3) {
    db.prepare("UPDATE properties SET moderation_status = 'pending', status = 'Draft', submitted_at = datetime('now') WHERE id = ?").run(property.id);
    db.prepare("INSERT INTO moderation_events (property_id, action, note) VALUES (?, 'hidden', 'Hidden after reports by 3 confirmed members; waiting for review')").run(property.id);
    notify(property.owner_user_id || property.created_by, "property_moderation", "Your listing is hidden for a check", `${property.title}. Several people reported it. Our team will review it soon.`, `/properties/${property.id}`);
    audit(req, "property.hidden_by_reports", { actorId: null, entity: "property", entityId: property.id });
  }
  refreshListing(property.id);
  res.status(201).json({ message: "Thanks. Our team will review this listing." });
});

// ---- Blog posts (published only) ----
router.get("/:region/posts", requireRegion, (req, res) => {
  res.json({ data: publicPostList(req.region), categories: CATEGORIES_BY_REGION[req.region] });
});
router.get("/:region/posts/:category/:slug", requireRegion, (req, res) => {
  const post = publicPost(req.region, req.params.category, req.params.slug);
  if (!post) return res.status(404).json({ error: "Post not found." });
  res.json({ data: post });
});

// ---- News & Insights (published only) ----
router.get("/:region/news", requireRegion, (req, res) => {
  res.json({ data: publicNewsList(req.region), categories: NEWS_CATEGORIES });
});
router.get("/:region/news/:slug", requireRegion, (req, res) => {
  const item = publicNews(req.region, req.params.slug);
  if (!item) return res.status(404).json({ error: "Story not found." });
  res.json({ data: item });
});

// ---- Blog engagement: views, likes, comments ----
const limitLike = rateLimit({ name: "blog-like", limit: 60, windowMs: 60 * 60_000 });
const limitComment = rateLimit({ name: "blog-comment", limit: 10, windowMs: 60 * 60_000 });
const BLOG_PART = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function blogKey(req, res, next) {
  const { category, slug } = req.params;
  if (!BLOG_PART.test(category) || !BLOG_PART.test(slug) || category.length > 60 || slug.length > 140) {
    return res.status(400).json({ error: "Unknown post." });
  }
  req.postKey = `${req.region}:${category}/${slug}`;
  next();
}
// Signed-in readers like as themselves; others by a hashed IP + browser (no cookies).
const likerId = (req) => (req.account ? `u:${req.account.id}` : `v:${crypto.createHash("sha256").update(`${clientIp(req)}|${userAgent(req)}`).digest("hex").slice(0, 32)}`);
const blogStats = (key) => db.prepare("SELECT views, likes FROM blog_stats WHERE post_key = ?").get(key) || { views: 0, likes: 0 };
const ensureStats = (key) => db.prepare("INSERT OR IGNORE INTO blog_stats (post_key) VALUES (?)").run(key);
const mapComment = (c, account) => ({ id: c.id, name: c.name, body: c.body, createdAt: c.created_at, mine: !!account && c.user_id === account.id });
const BLOG = "/:region/blog/:category/:slug";

router.get(BLOG, requireRegion, blogKey, loadAccount, (req, res) => {
  const comments = db
    .prepare("SELECT * FROM blog_comments WHERE post_key = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200")
    .all(req.postKey)
    .map((c) => mapComment(c, req.account));
  const liked = !!db.prepare("SELECT 1 FROM blog_likes WHERE post_key = ? AND who = ?").get(req.postKey, likerId(req));
  res.set("Cache-Control", "no-store").json({ data: { ...blogStats(req.postKey), liked, comments, signedIn: !!req.account } });
});

// One view per visitor per post per day.
router.post(`${BLOG}/view`, requireRegion, blogKey, limitView, (req, res) => {
  const day = new Date().toISOString().slice(0, 10);
  const visitor = crypto.createHash("sha256").update(`${clientIp(req)}|${userAgent(req)}|${day}`).digest("hex").slice(0, 32);
  const r = db.prepare("INSERT OR IGNORE INTO blog_views (post_key, day, visitor_hash) VALUES (?, ?, ?)").run(req.postKey, day, visitor);
  if (r.changes) {
    ensureStats(req.postKey);
    db.prepare("UPDATE blog_stats SET views = views + 1 WHERE post_key = ?").run(req.postKey);
  }
  res.json({ data: blogStats(req.postKey) });
});

// Like / unlike.
router.post(`${BLOG}/like`, requireRegion, blogKey, limitLike, loadAccount, (req, res) => {
  const who = likerId(req);
  ensureStats(req.postKey);
  const liked = db.transaction(() => {
    if (db.prepare("DELETE FROM blog_likes WHERE post_key = ? AND who = ?").run(req.postKey, who).changes) {
      db.prepare("UPDATE blog_stats SET likes = MAX(0, likes - 1) WHERE post_key = ?").run(req.postKey);
      return false;
    }
    db.prepare("INSERT INTO blog_likes (post_key, who) VALUES (?, ?)").run(req.postKey, who);
    db.prepare("UPDATE blog_stats SET likes = likes + 1 WHERE post_key = ?").run(req.postKey);
    return true;
  })();
  res.json({ data: { liked, likes: blogStats(req.postKey).likes } });
});

// Comments need an account, so every comment has a real person behind it.
router.post(`${BLOG}/comments`, requireRegion, blogKey, limitComment, loadAccount, requireAccount, (req, res) => {
  const body = cleanString(req.body?.body, 1000).trim();
  if (body.length < 2) return res.status(400).json({ error: "Write a comment first." });
  const name = cleanString(req.account.name || "Reader", 80);
  const id = nanoid();
  db.prepare("INSERT INTO blog_comments (id, post_key, user_id, name, body) VALUES (?, ?, ?, ?, ?)").run(id, req.postKey, req.account.id, name, body);
  res.status(201).json({ data: mapComment(db.prepare("SELECT * FROM blog_comments WHERE id = ?").get(id), req.account) });
});

router.delete(`${BLOG}/comments/:id`, requireRegion, blogKey, loadAccount, requireAccount, (req, res) => {
  const r = db
    .prepare("UPDATE blog_comments SET deleted_at = datetime('now') WHERE id = ? AND post_key = ? AND user_id = ? AND deleted_at IS NULL")
    .run(req.params.id, req.postKey, req.account.id);
  if (!r.changes) return res.status(404).json({ error: "Comment not found." });
  res.status(204).end();
});

export default router;
