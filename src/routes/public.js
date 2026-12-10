import { Router } from "express";
import db from "../db.js";
import { mapProperty, mapFaq, mapSeoPage, mapSettings, mapBanner } from "../mappers.js";
import { normalizeRegion } from "../middleware/auth.js";
import { createLead } from "./leads.js";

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
        .prepare("SELECT * FROM properties WHERE region = ? ORDER BY updated_at DESC")
        .all(req.region)
    : db
        .prepare(
          "SELECT * FROM properties WHERE region = ? AND status = 'Active' ORDER BY updated_at DESC"
        )
        .all(req.region);
  res.json({ data: rows.map(mapProperty) });
});

router.get("/:region/properties/:slug", requireRegion, (req, res) => {
  const row = db
    .prepare(
      "SELECT * FROM properties WHERE region = ? AND slug = ? AND status IN ('Active', 'Pending', 'Sold')"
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

export default router;
