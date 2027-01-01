// Super Admin tools (Phase 3 moderation and Phase 9): listing review queue,
// users, verification requests, listing reports and the audit log.
// Staff only (requireAuth checks the admin role on every request).

import { Router } from "express";
import db from "../db.js";
import { mailBoxesOf, requireAuth } from "../middleware/auth.js";
import { unreadIn } from "../lib/mailbox.js";
import { audit } from "../lib/security.js";
import { metrics } from "../lib/metrics.js";
import { revokeAllSessions } from "../lib/accounts.js";
import { mapListing } from "../lib/properties.js";
import { notify } from "../lib/notify.js";
import { sendIfOpen, SITE, DASH } from "../lib/whatsapp.js";
import { startWaiting } from "../lib/plans.js";
import { offerAfterLive } from "../lib/recommend.js";
import { refreshListing, checkBroker, trustOf } from "../lib/trust/index.js";
import { signedUrl } from "../lib/privateFiles.js";
import { KEEP_DAYS, listTrash, restoreFromTrash } from "../lib/trash.js";
import { page } from "./app/helpers.js";

const router = Router();
router.use(requireAuth);

const oneOf = (v, list) => (list.includes(v) ? v : null);
// One page at a time with ?page=; without it the newest `max` rows, as before.
const part = (req, max) => (req.query.page ? page(req) : { limit: max, offset: 0, page: 1 });
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// How fast the API answers (p50, p95) and what fails, since it last started.
router.get("/metrics", (_req, res) => res.json({ data: metrics() }));

// Employees get only the counts of their own sections.
const COUNT_OF = { pendingListings: "moderation", openReports: "reports", pendingVerifications: "verifications", flaggedUsers: "flagged", reraToCheck: "rera", pendingPayments: "packages" };
router.get("/overview", (req, res) => {
  const count = (sql, ...a) => db.prepare(sql).get(...a).n;
  const data = {
      users: count("SELECT COUNT(*) n FROM users WHERE role = 'member' AND deleted_at IS NULL"),
      newUsersWeek: count("SELECT COUNT(*) n FROM users WHERE role = 'member' AND created_at >= datetime('now','-7 days')"),
      roles: db.prepare("SELECT r.role, COUNT(*) n FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.deleted_at IS NULL GROUP BY r.role").all(),
      pendingListings: count("SELECT COUNT(*) n FROM properties WHERE moderation_status = 'pending' AND deleted_at IS NULL"),
      ownerListingsLive: count("SELECT COUNT(*) n FROM properties WHERE (owner_user_id IS NOT NULL OR organization_id IS NOT NULL) AND status = 'Active' AND deleted_at IS NULL"),
      openReports: count("SELECT COUNT(*) n FROM property_reports WHERE status = 'open'"),
      pendingVerifications: count("SELECT COUNT(*) n FROM verification_requests WHERE status = 'pending'"),
      flaggedUsers: count("SELECT COUNT(*) n FROM users WHERE needs_review <> '' AND deleted_at IS NULL"),
      reraToCheck: count("SELECT COUNT(*) n FROM properties WHERE rera_number <> '' AND rera_check = '' AND status = 'Active' AND region = 'India' AND deleted_at IS NULL"),
      pendingPayments: count("SELECT (SELECT COUNT(*) FROM orders WHERE status = 'checking' OR problem <> '' AND status IN ('paid','partially_refunded','refunded')) + (SELECT COUNT(*) FROM subscriptions WHERE status IN ('pending','refund_due')) n"),
      leadDisputes: count("SELECT COUNT(*) n FROM lead_allocations WHERE status = 'disputed'"),
      unreadMail: count("SELECT COUNT(*) n FROM mail_messages WHERE direction = 'in' AND read_at IS NULL AND done_at IS NULL"),
      organizations: count("SELECT COUNT(*) n FROM organizations WHERE deleted_at IS NULL"),
      leadsWeek: count("SELECT COUNT(*) n FROM leads WHERE created_at >= datetime('now','-7 days') AND deleted_at IS NULL"),
  };
  if (!req.user.access) return res.json({ data });
  const own = Object.fromEntries(Object.entries(COUNT_OF).filter(([, s]) => req.user.access[s]).map(([k]) => [k, data[k]]));
  res.json({ data: { ...own, unreadMail: unreadIn(mailBoxesOf(req.user).read) } });
});

// ---------------------------------------------------------------- moderation

router.get("/moderation", (req, res) => {
  const status = oneOf(req.query.status, ["pending", "changes_requested", "rejected", "approved"]) || "pending";
  const { limit, offset, page: pageNo } = part(req, 200);
  const total = db.prepare("SELECT COUNT(*) n FROM properties p WHERE p.moderation_status = ? AND p.deleted_at IS NULL AND (p.owner_user_id IS NOT NULL OR p.organization_id IS NOT NULL)").get(status).n;
  const rows = db
    .prepare(
      `SELECT p.*, u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone, o.name AS org_name
       FROM properties p LEFT JOIN users u ON u.id = COALESCE(p.owner_user_id, p.created_by)
       LEFT JOIN organizations o ON o.id = p.organization_id
       WHERE p.moderation_status = ? AND p.deleted_at IS NULL AND (p.owner_user_id IS NOT NULL OR p.organization_id IS NOT NULL)
       ORDER BY COALESCE(p.submitted_at, p.updated_at) ${status === "pending" ? "ASC" : "DESC"}, p.id LIMIT ? OFFSET ?`
    )
    .all(status, limit, offset);
  res.json({
    data: rows.map((r) => ({
      ...mapListing(r, { owner: true }),
      ownerName: r.owner_name,
      ownerEmail: r.owner_email,
      ownerPhone: r.owner_phone,
      organizationName: r.org_name || "",
      flags: JSON.parse(r.review_flags || "[]"),
      trust: trustOf(r.id, r.trust_score),
      history: db.prepare("SELECT action, note, created_at FROM moderation_events WHERE property_id = ? ORDER BY created_at DESC LIMIT 10").all(r.id),
    })),
    total,
    page: pageNo,
    limit,
  });
});

router.post("/properties/:id/moderate", (req, res) => {
  const p = db.prepare("SELECT * FROM properties WHERE id = ? AND deleted_at IS NULL").get(req.params.id);
  if (!p) return res.status(404).json({ error: "Listing not found." });
  const action = oneOf(req.body?.action, ["approve", "reject", "changes"]);
  const note = clip(req.body?.note, 1000);
  if (!action) return res.status(400).json({ error: "Choose approve, reject or request changes." });
  if (action !== "approve" && note.length < 5) return res.status(400).json({ error: "Write a reason the owner can act on." });
  const next = { approve: "approved", reject: "rejected", changes: "changes_requested" }[action];
  db.prepare(
    `UPDATE properties SET moderation_status = ?, moderation_note = ?, status = ?, paused = 0,
       approved_at = CASE WHEN ? = 'approved' THEN datetime('now') ELSE approved_at END, updated_at = datetime('now') WHERE id = ?`
  ).run(next, note, next === "approved" ? "Active" : "Draft", next, p.id);
  db.prepare("INSERT INTO moderation_events (property_id, actor_id, action, note) VALUES (?, ?, ?, ?)").run(p.id, req.user.id, next, note);
  const title = { approved: "Your listing is live", rejected: "Your listing was not approved", changes_requested: "Changes needed on your listing" }[next];
  refreshListing(p.id);
  if (next === "approved") {
    checkBroker(p.owner_user_id);
    startWaiting(); // a promotion paid during review starts now
  }
  const recipients = new Set([p.owner_user_id, p.created_by].filter(Boolean));
  for (const u of recipients) notify(u, "property_moderation", title, `${p.title}${note ? `: ${note}` : ""}`, `/properties/${p.id}`);
  if (next === "approved") offerAfterLive(p.id);
  // Wrote to us on WhatsApp in the last day: tell the owner there too.
  const phone = db.prepare("SELECT phone FROM users WHERE id = ?").get(p.owner_user_id || p.created_by)?.phone;
  const news = {
    approved: `Badhai ho, aapki property live hai: ${p.title}\n${SITE()}/properties/${p.slug}`,
    rejected: `Aapki property approve nahi hui: ${p.title}\nKaaran: ${note}\n${DASH()}/properties/${p.id}`,
    changes_requested: `Aapki property mein badlav chahiye: ${p.title}\n${note}\n${DASH()}/properties/${p.id}`,
  }[next];
  if (p.region === "India") sendIfOpen(phone, news).catch(() => {});
  audit(req, `property.${next}`, { entity: "property", entityId: p.id, meta: { note } });
  res.json({ success: true });
});

// ---------------------------------------------------------------- users

router.get("/users", (req, res) => {
  const where = ["u.role = 'member'", "u.deleted_at IS NULL"];
  const params = {};
  if (req.query.q) {
    where.push("(u.name LIKE @q OR u.email LIKE @q OR u.phone LIKE @q)");
    params.q = `%${clip(req.query.q, 80)}%`;
  }
  if (req.query.role) {
    where.push("EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = @role)");
    params.role = clip(req.query.role, 30);
  }
  if (oneOf(req.query.status, ["active", "suspended"])) {
    where.push("u.status = @status");
    params.status = req.query.status;
  }
  const { limit, offset, page: p } = part(req, 500);
  const total = db.prepare(`SELECT COUNT(*) n FROM users u WHERE ${where.join(" AND ")}`).get(params).n;
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.phone, u.status, u.email_verified, u.phone_verified, u.created_at, u.last_login_at,
         (SELECT group_concat(role) FROM user_roles r WHERE r.user_id = u.id) AS roles,
         (SELECT verified_at FROM user_profiles p WHERE p.user_id = u.id) AS verified_at,
         (SELECT COUNT(*) FROM properties p WHERE (p.owner_user_id = u.id OR p.created_by = u.id) AND p.deleted_at IS NULL) AS listings
       FROM users u WHERE ${where.join(" AND ")} ORDER BY u.created_at DESC, u.id LIMIT @limit OFFSET @offset`
    )
    .all({ ...params, limit, offset });
  res.json({ data: rows.map((r) => ({ ...r, roles: (r.roles || "").split(",").filter(Boolean), verified: Boolean(r.verified_at) })), total, page: p, limit });
});

router.patch("/users/:id", (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member' AND deleted_at IS NULL").get(req.params.id);
  if (!u) return res.status(404).json({ error: "User not found." });
  const status = oneOf(req.body?.status, ["active", "suspended"]);
  if (!status) return res.status(400).json({ error: "Choose active or suspended." });
  db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, u.id);
  if (status === "suspended") {
    revokeAllSessions(u.id);
    // Their live listings are hidden while suspended.
    db.prepare("UPDATE properties SET status = 'Draft', paused = 1 WHERE owner_user_id = ? AND status = 'Active'").run(u.id);
  }
  audit(req, `user.${status}`, { entity: "user", entityId: u.id, meta: { reason: clip(req.body?.reason, 300) } });
  res.json({ success: true });
});

// ---------------------------------------------------------------- verification

router.get("/verifications", (req, res) => {
  const status = oneOf(req.query.status, ["pending", "approved", "rejected"]) || "pending";
  const { limit, offset, page: p } = part(req, 300);
  const total = db.prepare("SELECT COUNT(*) n FROM verification_requests v JOIN users u ON u.id = v.user_id WHERE v.status = ?").get(status).n;
  const rows = db
    .prepare(
      `SELECT v.*, u.name AS user_name, u.email AS user_email, o.name AS org_name FROM verification_requests v
       JOIN users u ON u.id = v.user_id LEFT JOIN organizations o ON o.id = v.organization_id
       WHERE v.status = ? ORDER BY v.created_at ${status === "pending" ? "ASC" : "DESC"}, v.id LIMIT ? OFFSET ?`
    )
    .all(status, limit, offset);
  res.json({ data: rows.map((r) => ({ ...r, viewUrl: r.document_url ? signedUrl(r.document_url) : "", details: JSON.parse(r.details || "{}") })), total, page: p, limit });
});

router.post("/verifications/:id", (req, res) => {
  const v = db.prepare("SELECT * FROM verification_requests WHERE id = ? AND status = 'pending'").get(req.params.id);
  if (!v) return res.status(404).json({ error: "Request not found or already reviewed." });
  const action = oneOf(req.body?.action, ["approve", "reject"]);
  const note = clip(req.body?.note, 500);
  if (!action) return res.status(400).json({ error: "Choose approve or reject." });
  if (action === "reject" && note.length < 5) return res.status(400).json({ error: "Write a reason." });
  const status = action === "approve" ? "approved" : "rejected";
  db.transaction(() => {
    db.prepare("UPDATE verification_requests SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?").run(status, note, req.user.id, v.id);
    if (status === "approved") {
      if (v.kind === "property") return;
      if (v.organization_id) db.prepare("UPDATE organizations SET verified_at = datetime('now') WHERE id = ?").run(v.organization_id);
      else db.prepare("UPDATE user_profiles SET verified_at = datetime('now') WHERE user_id = ?").run(v.user_id);
    }
  })();
  const listing = v.kind === "property" ? JSON.parse(v.details) : null;
  if (listing) refreshListing(listing.propertyId);
  notify(v.user_id, "verification", listing ? `Document ${status}: ${listing.title}` : status === "approved" ? "You are now verified" : "Verification not approved", note, listing ? `/properties/${listing.propertyId}` : "/settings/verification");
  audit(req, `verification.${status}`, { entity: "verification", entityId: v.id });
  res.json({ success: true });
});

// ---------------------------------------------------------------- reports

router.get("/reports", (req, res) => {
  const status = oneOf(req.query.status, ["open", "resolved", "dismissed"]) || "open";
  const { limit, offset, page: p } = part(req, 300);
  const total = db.prepare("SELECT COUNT(*) n FROM property_reports r JOIN properties p ON p.id = r.property_id WHERE r.status = ?").get(status).n;
  const rows = db
    .prepare(
      `SELECT r.*, p.title, p.slug, p.region, p.status AS property_status, (r.reporter_user_id IS NOT NULL) AS signed_in FROM property_reports r
       JOIN properties p ON p.id = r.property_id WHERE r.status = ? ORDER BY r.created_at DESC, r.id LIMIT ? OFFSET ?`
    )
    .all(status, limit, offset);
  res.json({ data: rows, total, page: p, limit });
});

router.patch("/reports/:id", (req, res) => {
  const status = oneOf(req.body?.status, ["resolved", "dismissed", "open"]);
  if (!status) return res.status(400).json({ error: "Unknown status." });
  const r = db
    .prepare("UPDATE property_reports SET status = ?, resolution_note = ?, resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE datetime('now') END WHERE id = ?")
    .run(status, clip(req.body?.note, 500), status, req.params.id);
  if (!r.changes) return res.status(404).json({ error: "Report not found." });
  refreshListing(db.prepare("SELECT property_id FROM property_reports WHERE id = ?").get(req.params.id).property_id);
  audit(req, `report.${status}`, { entity: "report", entityId: req.params.id });
  res.json({ success: true });
});

// ---------------------------------------------------------------- deleted items (admins only, see lib/staff.js)

router.get("/trash", (req, res) => {
  const { limit, offset, page: p } = page(req);
  const { rows, total } = listTrash({ limit, offset });
  res.json({ data: rows, total, page: p, limit, keepDays: KEEP_DAYS });
});

router.post("/trash/:id/restore", (req, res) => {
  const r = restoreFromTrash(req.params.id);
  if (r.error) return res.status(r.status).json({ error: r.error });
  audit(req, "trash.restored", { entity: r.item.kind, entityId: r.item.id });
  res.json({ data: r.item });
});

// ---------------------------------------------------------------- audit log

router.get("/audit", (req, res) => {
  const where = ["1=1"];
  const params = {};
  if (req.query.action) {
    where.push("a.action LIKE @action");
    params.action = `${clip(req.query.action, 40)}%`;
  }
  if (req.query.entity) {
    where.push("a.entity = @entity");
    params.entity = clip(req.query.entity, 30);
  }
  if (req.query.actor) {
    where.push("a.actor_id = @actor");
    params.actor = clip(req.query.actor, 40);
  }
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const before = Number(req.query.before) || null;
  if (before) {
    where.push("a.id < @before");
    params.before = before;
  }
  const rows = db
    .prepare(
      `SELECT a.*, u.name AS actor_name, u.email AS actor_email FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE ${where.join(" AND ")} ORDER BY a.id DESC LIMIT ${limit}`
    )
    .all(params);
  res.json({ data: rows.map((r) => ({ ...r, meta: JSON.parse(r.meta || "{}") })) });
});

router.get("/organizations", (req, res) => {
  const { limit, offset, page: p } = part(req, 500);
  const total = db.prepare("SELECT COUNT(*) n FROM organizations WHERE deleted_at IS NULL").get().n;
  const rows = db
    .prepare(
      `SELECT o.*, (SELECT COUNT(*) FROM organization_members m WHERE m.organization_id = o.id AND m.status = 'active') AS members,
         (SELECT COUNT(*) FROM properties p WHERE p.organization_id = o.id AND p.deleted_at IS NULL) AS listings
       FROM organizations o WHERE o.deleted_at IS NULL ORDER BY o.created_at DESC, o.id LIMIT ? OFFSET ?`
    )
    .all(limit, offset);
  res.json({ data: rows, total, page: p, limit });
});

export default router;
