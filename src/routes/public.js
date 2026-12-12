import { Router } from "express";
import db from "../db.js";
import { mapProperty, mapFaq, mapSeoPage, mapSettings, mapBanner } from "../mappers.js";
import { normalizeRegion } from "../middleware/auth.js";
import { createLead } from "./leads.js";
import crypto from "crypto";
import { nanoid } from "nanoid";
import { rateLimit, clientIp, userAgent, audit } from "../lib/security.js";
import { normalizeEmail, normalizePhone, cleanString } from "../lib/validate.js";
import { loadAccount } from "../lib/accounts.js";
import { createListingLead } from "../lib/leads.js";
import { listingContact } from "../lib/listingContact.js";
import { shareImage } from "../lib/shareImage.js";

const router = Router();

function requireRegion(req, res, next) {
  const region = normalizeRegion(req.params.region);
  if (!region) {
    return res.status(400).json({ error: "Region must be India, UK, or US." });
  }
  req.region = region;
  next();
}

router.get("/:region/properties", requireRegion, (req, res) => {
  const includeAll = req.query.all === "true";
  const rows = includeAll
    ? db
        .prepare("SELECT * FROM properties WHERE region = ? AND deleted_at IS NULL ORDER BY updated_at DESC")
        .all(req.region)
    : db
        .prepare(
          "SELECT * FROM properties WHERE region = ? AND status = 'Active' AND deleted_at IS NULL ORDER BY updated_at DESC"
        )
        .all(req.region);
  res.json({ data: rows.map(mapProperty) });
});

router.get("/:region/properties/:slug", requireRegion, (req, res) => {
  const row = db
    .prepare(
      "SELECT * FROM properties WHERE region = ? AND slug = ? AND status IN ('Active', 'Pending', 'Sold') AND deleted_at IS NULL"
    )
    .get(req.region, req.params.slug);
  if (!row) return res.status(404).json({ error: "Property not found." });
  res.json({ data: mapProperty(row) });
});

router.get("/:region/faqs", requireRegion, (req, res) => {
  const rows = db
    .prepare("SELECT * FROM faqs WHERE region = ? ORDER BY category, question")
    .all(req.region);
  res.json({ data: rows.map(mapFaq) });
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
    .prepare("SELECT * FROM seo_pages WHERE region = ? ORDER BY page_type")
    .all(req.region);
  res.json({ data: rows.map(mapSeoPage) });
});

router.get("/:region/settings", requireRegion, (req, res) => {
  const row = db.prepare("SELECT * FROM settings WHERE region = ?").get(req.region);
  if (!row) return res.status(404).json({ error: "Settings not found." });
  res.json({ data: mapSettings(row) });
});

router.post("/:region/leads", requireRegion, (req, res) => {
  const body = req.body || {};
  const subject = String(body.subject || "").toLowerCase();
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
    message: body.message || body.subject || "",
    source: body.source || "contact",
  });

  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error });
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
router.post("/:region/properties/:slug/view", requireRegion, limitView, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(204).end();
  const day = new Date().toISOString().slice(0, 10);
  const visitor = crypto.createHash("sha256").update(`${clientIp(req)}|${userAgent(req)}|${day}`).digest("hex").slice(0, 32);
  const r = db.prepare("INSERT OR IGNORE INTO property_views (property_id, day, visitor_hash) VALUES (?, ?, ?)").run(property.id, day, visitor);
  if (r.changes) db.prepare("UPDATE properties SET views = views + 1 WHERE id = ?").run(property.id);
  res.status(204).end();
});

const REPORT_REASONS = ["wrong_details", "already_sold", "fake_listing", "wrong_price", "spam", "other"];
router.post("/:region/properties/:slug/report", requireRegion, limitReport, loadAccount, (req, res) => {
  const property = liveListing(req.region, req.params.slug);
  if (!property) return res.status(404).json({ error: "Listing not found." });
  const reason = String(req.body?.reason || "");
  if (!REPORT_REASONS.includes(reason)) return res.status(400).json({ error: "Choose a reason." });
  db.prepare("INSERT INTO property_reports (id, property_id, reporter_user_id, reason, details) VALUES (?, ?, ?, ?, ?)").run(
    nanoid(), property.id, req.account?.id || null, reason, cleanString(req.body?.details, 1000)
  );
  res.status(201).json({ message: "Thanks. Our team will review this listing." });
});

export default router;
