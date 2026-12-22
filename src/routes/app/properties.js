// Phase 3: listings owned by the signed-in user or their company.
// Flow: draft -> submit -> admin review (approve / reject / request changes)
// -> live. Editing a live listing sends it back for review.

import { Router } from "express";
import { nanoid } from "nanoid";
import { readFields, fieldErrors, insertListing, updateListing, replaceMedia } from "../../lib/listingWrite.js";
import db from "../../db.js";
import { audit } from "../../lib/security.js";
import { PROPERTY_SCOPE, findPropertyFor, canEditProperty, orgRole, memberships } from "../../lib/access.js";
import { PURPOSES, CATEGORIES, TYPES, FURNISHING, FACING, PROJECT_STATUSES, mapListing, missingForSubmit, fillAutoText } from "../../lib/properties.js";
import { fail, notFound, page } from "./helpers.js";
import { textProblems, reviewSubmitted } from "../../lib/moderation.js";

const router = Router();
// ---------------------------------------------------------------- list / read

router.get("/meta", (_req, res) => {
  res.json({ data: { purposes: PURPOSES, categories: CATEGORIES, types: TYPES, furnishing: FURNISHING, facing: FACING, projectStatuses: PROJECT_STATUSES } });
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

  const id = insertListing(v, { owner: orgId ? null : req.account.id, org: orgId, listedBy, createdBy: req.account.id });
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
  updateListing(p.id, v, { backToDraft });
  if (backToDraft) db.prepare("INSERT INTO moderation_events (property_id, actor_id, action, note) VALUES (?, ?, 'edited', 'Edited after review; hidden until submitted and approved again')").run(p.id, req.account.id);
  audit(req, "property.updated", { entity: "property", entityId: p.id });
  res.json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(p.id), { owner: true }), wentBackToDraft: backToDraft });
});

// Replaces the full media list in the given order (first photo is the cover).
router.put("/:id/media", loadEditable, (req, res) => {
  const p = req.property;
  if (p.moderation_status === "pending") return fail(res, 409, "This listing is under review. Wait for the result before editing.");
  const backToDraft = ["approved", "rejected"].includes(p.moderation_status);
  const problem = replaceMedia(p.id, req.body?.items, { backToDraft });
  if (problem) return fail(res, 400, problem);
  res.json({ data: mapListing(db.prepare("SELECT * FROM properties WHERE id = ?").get(p.id), { owner: true }), wentBackToDraft: backToDraft });
});

// ---------------------------------------------------------------- lifecycle

router.post("/:id/submit", loadEditable, (req, res) => {
  const p = req.property;
  if (!["draft", "changes_requested", "rejected"].includes(p.moderation_status)) {
    return fail(res, 409, p.moderation_status === "pending" ? "Already under review." : "This listing is already approved.");
  }
  const full = fillAutoText(p);
  const missing = [...missingForSubmit(full), ...textProblems(full)];
  if (missing.length) return fail(res, 400, "Some details are missing.", { missing });
  db.prepare(
    "UPDATE properties SET moderation_status = 'pending', submitted_at = datetime('now'), moderation_note = '', status = 'Draft', updated_at = datetime('now') WHERE id = ?"
  ).run(p.id);
  db.prepare("INSERT INTO moderation_events (property_id, actor_id, action) VALUES (?, ?, 'submitted')").run(p.id, req.account.id);
  audit(req, "property.submitted", { entity: "property", entityId: p.id });
  reviewSubmitted(p.id, req).catch((e) => console.error("Listing check failed:", e.message));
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
    const copy = cols.filter((c) => !["id", "slug", "title", "status", "moderation_status", "moderation_note", "submitted_at", "approved_at", "paused", "views", "created_at", "updated_at", "deleted_at", "created_by", "trust_score", "price_label", "price_diff_pct", "featured_until", "review_flags", "rera_check", "rera_checked_at", "rera_completion", "embedding", "embedding_key"].includes(c));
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
