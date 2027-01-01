// Admin panel listings: the same form, fields and rules as the user dashboard
// (lib/listingWrite.js), but staff can edit any listing and publish directly.

import { offerAfterLive } from "../lib/recommend.js";
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { notify } from "../lib/notify.js";
import { PURPOSES, CATEGORIES, TYPES, FURNISHING, FACING, PROJECT_STATUSES, mapListing, missingForSubmit, fillAutoText } from "../lib/properties.js";
import { readFields, fieldErrors, insertListing, updateListing, replaceMedia } from "../lib/listingWrite.js";
import { page } from "./app/helpers.js";

const router = Router();
router.use(requireAuth);

const load = (id) => db.prepare("SELECT * FROM properties WHERE id = ? AND deleted_at IS NULL").get(id);
const history = (id) =>
  db.prepare("SELECT action, note, created_at FROM moderation_events WHERE property_id = ? ORDER BY created_at DESC LIMIT 30").all(id);
const view = (p) => ({ ...mapListing(p, { owner: true }), canEdit: true, history: history(p.id) });

router.get("/meta", (_req, res) => {
  res.json({ data: { purposes: PURPOSES, categories: CATEGORIES, types: TYPES, furnishing: FURNISHING, facing: FACING, projectStatuses: PROJECT_STATUSES } });
});

router.get("/", (req, res) => {
  const { limit, offset, page: p } = page(req);
  const where = ["p.deleted_at IS NULL", "p.region = 'India'"];
  const params = {};
  const state = req.query.state;
  if (state === "live") where.push("p.moderation_status = 'approved' AND p.status = 'Active' AND p.paused = 0");
  else if (state === "in_review") where.push("p.moderation_status = 'pending'");
  else if (state === "draft") where.push("p.moderation_status IN ('draft','changes_requested')");
  else if (state === "sold") where.push("p.status = 'Sold'");
  if (PURPOSES.includes(req.query.purpose)) {
    where.push("p.purpose = @purpose");
    params.purpose = req.query.purpose;
  }
  if (req.query.q) {
    where.push("(p.title LIKE @q OR p.locality LIKE @q OR p.city LIKE @q OR p.builder_name LIKE @q)");
    params.q = `%${String(req.query.q).slice(0, 80)}%`;
  }
  const sql = where.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) n FROM properties p WHERE ${sql}`).get(params).n;
  const rows = db
    .prepare(
      `SELECT p.*, u.name AS owner_name, o.name AS org_name FROM properties p
       LEFT JOIN users u ON u.id = p.owner_user_id LEFT JOIN organizations o ON o.id = p.organization_id
       WHERE ${sql} ORDER BY p.updated_at DESC LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset });
  res.json({
    data: rows.map((r) => ({ ...mapListing(r, { owner: true }), ownerName: r.org_name || r.owner_name || "HomiqueGuide" })),
    total,
    page: p,
    limit,
  });
});

router.get("/:id", (req, res) => {
  const p = load(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  res.json({ data: view(p) });
});

router.post("/", (req, res) => {
  const { v, errors } = readFields({ ...(req.body || {}), region: "India" });
  if (!v.title) errors.title = "Enter a title.";
  if (Object.keys(errors).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: fieldErrors(errors) });
  const id = insertListing(v, { listedBy: "admin", createdBy: req.user.id });
  audit(req, "property.created", { entity: "property", entityId: id, meta: { by: "admin" } });
  res.status(201).json({ data: view(load(id)) });
});

router.put("/:id", (req, res) => {
  const p = load(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  const { v, errors } = readFields({ ...(req.body || {}), region: "India" }, p);
  if (Object.keys(errors).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: fieldErrors(errors) });
  updateListing(p.id, v);
  audit(req, "property.updated", { entity: "property", entityId: p.id, meta: { by: "admin" } });
  res.json({ data: view(load(p.id)) });
});

router.put("/:id/media", (req, res) => {
  const p = load(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  const problem = replaceMedia(p.id, req.body?.items, { staff: true });
  if (problem) return res.status(400).json({ error: problem });
  res.json({ data: view(load(p.id)) });
});

// Puts the listing on the website at once (staff do not need review).
router.post("/:id/publish", (req, res) => {
  const p = load(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  const missing = missingForSubmit(fillAutoText(p));
  if (missing.length) return res.status(400).json({ error: "Some details are missing.", missing });
  db.prepare(
    `UPDATE properties SET moderation_status = 'approved', moderation_note = '', status = 'Active', paused = 0,
       approved_at = COALESCE(approved_at, datetime('now')), updated_at = datetime('now') WHERE id = ?`
  ).run(p.id);
  db.prepare("INSERT INTO moderation_events (property_id, actor_id, action, note) VALUES (?, ?, 'approved', 'Published by admin')").run(p.id, req.user.id);
  for (const u of new Set([p.owner_user_id, p.created_by].filter((x) => x && x !== req.user.id))) {
    notify(u, "property_moderation", "Your listing is live", p.title, `/properties/${p.id}`);
  }
  if (p.owner_user_id && p.owner_user_id !== req.user.id) offerAfterLive(p.id);
  audit(req, "property.approved", { entity: "property", entityId: p.id, meta: { by: "admin" } });
  res.json({ data: view(load(p.id)) });
});

router.post("/:id/unpublish", (req, res) => {
  const p = load(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  db.prepare("UPDATE properties SET moderation_status = 'draft', status = 'Draft', updated_at = datetime('now') WHERE id = ?").run(p.id);
  db.prepare("INSERT INTO moderation_events (property_id, actor_id, action, note) VALUES (?, ?, 'unpublished', 'Hidden by admin')").run(p.id, req.user.id);
  audit(req, "property.unpublished", { entity: "property", entityId: p.id });
  res.json({ data: view(load(p.id)) });
});

router.delete("/:id", (req, res) => {
  const p = load(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  db.prepare("UPDATE properties SET deleted_at = datetime('now'), status = 'Draft', updated_at = datetime('now') WHERE id = ?").run(p.id);
  audit(req, "property.deleted", { entity: "property", entityId: p.id, meta: { by: "admin" } });
  res.json({ success: true });
});

export default router;
