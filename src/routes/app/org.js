// Phase 2: roles, organizations (agency / developer), teams, invitations and
// verification requests.

import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../../db.js";
import { audit, hashSecret, randomToken } from "../../lib/security.js";
import { normalizeEmail, normalizePhone, maskPhone } from "../../lib/validate.js";
import { mapAccount, getUserById } from "../../lib/accounts.js";
import { orgRole, isOrgAdmin, ORG_ADMIN_ROLES, memberships } from "../../lib/access.js";
import { notify } from "../../lib/notify.js";
import { emailConfigured, emailIsDevMode, sendEmail } from "../../services/email.js";
import { fail, notFound, str, text, oneOf } from "./helpers.js";
import { mayUseDocument, mayShowPublicly } from "../../lib/privateFiles.js";

const router = Router();
const PERSONAL_ROLES = ["buyer", "tenant", "owner", "agent", "broker"];
const MEMBER_ROLES = ["admin", "manager", "agent"];
const INVITE_DAYS = 7;
const dashboardUrl = () => (process.env.DASHBOARD_URL || "http://localhost:5174").replace(/\/$/, "");

const me = (req) => mapAccount(getUserById(req.account.id));

// ---------------------------------------------------------------- roles

router.post("/roles", (req, res) => {
  const role = String(req.body?.role || "");
  if (!PERSONAL_ROLES.includes(role)) {
    return fail(res, 400, "This role cannot be added here. Agency and developer accounts are created as a company.");
  }
  db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(req.account.id, role);
  db.prepare("UPDATE users SET active_role = ?, updated_at = datetime('now') WHERE id = ?").run(role, req.account.id);
  audit(req, "account.role_added", { entity: "user", entityId: req.account.id, meta: { role } });
  res.json({ data: me(req) });
});

router.patch("/active-role", (req, res) => {
  const role = String(req.body?.role || "");
  const has = db.prepare("SELECT 1 FROM user_roles WHERE user_id = ? AND role = ?").get(req.account.id, role);
  if (!has) return fail(res, 400, "You do not have this role.");
  db.prepare("UPDATE users SET active_role = ? WHERE id = ?").run(role, req.account.id);
  res.json({ data: me(req) });
});

// ---------------------------------------------------------------- organizations

function mapOrg(o) {
  return {
    id: o.id,
    type: o.type,
    name: o.name,
    website: o.website,
    reraNumber: o.rera_number,
    gstNumber: o.gst_number,
    city: o.city,
    address: o.address,
    about: o.about,
    logoUrl: o.logo_url,
    leadRouting: o.lead_routing,
    verified: Boolean(o.verified_at),
    createdAt: o.created_at,
  };
}

function orgFields(b) {
  const f = {
    name: str(b.name, 120),
    website: str(b.website, 200),
    rera_number: str(b.reraNumber, 60),
    gst_number: str(b.gstNumber, 20).toUpperCase(),
    city: str(b.city, 80),
    address: str(b.address, 300),
    about: text(b.about, 2000),
    logo_url: /^\/uploads\/[A-Za-z0-9_-]+\.webp$/.test(b.logoUrl || "") && mayShowPublicly(b.logoUrl) ? b.logoUrl : "",
  };
  const errors = {};
  if (f.name.length < 2) errors.name = "Enter the company name.";
  if (f.website && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(f.website)) errors.website = "Website must start with http:// or https://";
  if (f.gst_number && !/^[0-9A-Z]{15}$/.test(f.gst_number)) errors.gstNumber = "GST number has 15 letters and digits.";
  return { f, errors };
}

// Create a company for an existing account (adds the agency/developer role).
router.post("/organizations", (req, res) => {
  const type = String(req.body?.type || "");
  if (!["agency", "developer"].includes(type)) return fail(res, 400, "Choose agency or developer.");
  if (memberships(req.account.id).some((m) => m.role === "owner" && m.type === type)) {
    return fail(res, 409, `You already own a ${type} company.`);
  }
  const { f, errors } = orgFields(req.body || {});
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });
  const id = nanoid();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO organizations (id, type, name, website, rera_number, gst_number, city, address, about, logo_url, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, type, f.name, f.website, f.rera_number, f.gst_number, f.city, f.address, f.about, f.logo_url, req.account.id);
    db.prepare("INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'owner')").run(id, req.account.id);
    db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(req.account.id, type);
    db.prepare("UPDATE users SET active_role = ? WHERE id = ?").run(type, req.account.id);
  })();
  audit(req, "org.created", { entity: "organization", entityId: id, meta: { type } });
  res.status(201).json({ data: { organization: mapOrg(db.prepare("SELECT * FROM organizations WHERE id = ?").get(id)), account: me(req) } });
});

function loadOrg(req, res, next) {
  const role = orgRole(req.account.id, req.params.id);
  if (!role) return notFound(res, "Company");
  req.org = db.prepare("SELECT * FROM organizations WHERE id = ?").get(req.params.id);
  req.orgRole = role;
  next();
}
const adminOnly = (req, res, next) =>
  ORG_ADMIN_ROLES.includes(req.orgRole) ? next() : fail(res, 403, "Only company owners and admins can do this.");

router.get("/organizations/:id", loadOrg, (req, res) => {
  const members = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.phone, m.role, m.created_at FROM organization_members m
       JOIN users u ON u.id = m.user_id WHERE m.organization_id = ? AND m.status = 'active' AND u.deleted_at IS NULL
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END, u.name`
    )
    .all(req.org.id);
  const isAdmin = ORG_ADMIN_ROLES.includes(req.orgRole);
  const invitations = isAdmin
    ? db
        .prepare(
          `SELECT id, email, phone, role, expires_at, created_at FROM invitations
           WHERE organization_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC`
        )
        .all(req.org.id, new Date().toISOString())
    : [];
  res.json({
    data: {
      organization: mapOrg(req.org),
      myRole: req.orgRole,
      members: members.map((m) => ({
        id: m.id,
        name: m.name,
        role: m.role,
        // Contact details of colleagues are shown to company admins only.
        email: isAdmin ? m.email : "",
        phone: isAdmin ? m.phone || "" : "",
        joinedAt: m.created_at,
      })),
      invitations: invitations.map((i) => ({
        id: i.id,
        email: i.email,
        phone: i.phone ? maskPhone(i.phone) : "",
        role: i.role,
        expiresAt: i.expires_at,
      })),
    },
  });
});

router.patch("/organizations/:id", loadOrg, adminOnly, (req, res) => {
  const b = req.body || {};
  const { f, errors } = orgFields({ ...mapOrg(req.org), ...b });
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });
  const routing = oneOf(b.leadRouting, ["listing_owner", "round_robin", "manual"], req.org.lead_routing);
  // Changing the registered name or RERA number needs a fresh verification.
  const resetVerify = req.org.verified_at && (f.name !== req.org.name || f.rera_number !== req.org.rera_number);
  db.prepare(
    `UPDATE organizations SET name=?, website=?, rera_number=?, gst_number=?, city=?, address=?, about=?, logo_url=?,
       lead_routing=?, verified_at=${resetVerify ? "NULL" : "verified_at"}, updated_at=datetime('now') WHERE id=?`
  ).run(f.name, f.website, f.rera_number, f.gst_number, f.city, f.address, f.about, f.logo_url, routing, req.org.id);
  audit(req, "org.updated", { entity: "organization", entityId: req.org.id });
  res.json({ data: mapOrg(db.prepare("SELECT * FROM organizations WHERE id = ?").get(req.org.id)) });
});

// ---------------------------------------------------------------- invitations

router.post("/organizations/:id/invitations", loadOrg, adminOnly, async (req, res) => {
  const b = req.body || {};
  const email = b.email ? normalizeEmail(b.email) : null;
  const phone = b.phone ? normalizePhone(b.phone) : null;
  const role = String(b.role || "agent");
  const errors = {};
  if (!email && !phone) errors.email = "Enter an email or mobile number.";
  if (b.email && !email) errors.email = "Enter a valid email address.";
  if (b.phone && !phone) errors.phone = "Enter a valid mobile number.";
  if (!MEMBER_ROLES.includes(role)) errors.role = "Choose a role.";
  if (role === "admin" && req.orgRole !== "owner") errors.role = "Only the owner can invite admins.";
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });

  const existing = db
    .prepare(
      `SELECT 1 FROM organization_members m JOIN users u ON u.id = m.user_id
       WHERE m.organization_id = ? AND m.status = 'active' AND (u.email = ? OR u.phone = ?)`
    )
    .get(req.org.id, email || "", phone || "");
  if (existing) return fail(res, 409, "This person is already in your team.");

  const token = randomToken(24);
  const id = nanoid();
  db.prepare(
    `INSERT INTO invitations (id, organization_id, email, phone, role, token_hash, invited_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, req.org.id, email || "", phone || "", role, hashSecret(token), req.account.id, new Date(Date.now() + INVITE_DAYS * 864e5).toISOString());
  const link = `${dashboardUrl()}/invite/${token}`;
  let emailed = false;
  if (email && (emailConfigured() || emailIsDevMode())) {
    try {
      const sent = await sendEmail({
        to: email,
        subject: `${req.account.name} invited you to ${req.org.name} on HomiqueGuide`,
        text: `You have been invited to join ${req.org.name} as ${role}.\n\nAccept: ${link}\n\nThe link works for ${INVITE_DAYS} days.`,
        html: `<p>You have been invited to join <strong>${req.org.name.replace(/</g, "&lt;")}</strong> as ${role}.</p><p><a href="${link}">Accept the invitation</a></p><p>The link works for ${INVITE_DAYS} days.</p>`,
      });
      emailed = sent && emailConfigured();
    } catch (e) {
      console.error("Invite email failed:", e.message);
    }
  }
  // If the invitee already has an account, tell them in the app too.
  const invitee = email
    ? db.prepare("SELECT id FROM users WHERE email = ? AND deleted_at IS NULL").get(email)
    : db.prepare("SELECT id FROM users WHERE phone = ? AND deleted_at IS NULL").get(phone);
  if (invitee) notify(invitee.id, "team", `Invitation to join ${req.org.name}`, `Role: ${role}`, `/invite/${token}`);
  audit(req, "org.invited", { entity: "organization", entityId: req.org.id, meta: { role, email: Boolean(email), phone: Boolean(phone) } });
  // The link is returned once so the admin can share it (e.g. on WhatsApp) when email is not set up.
  res.status(201).json({ data: { id, link, emailed, expiresInDays: INVITE_DAYS } });
});

router.delete("/organizations/:id/invitations/:inviteId", loadOrg, adminOnly, (req, res) => {
  const r = db
    .prepare("UPDATE invitations SET revoked_at = datetime('now') WHERE id = ? AND organization_id = ? AND accepted_at IS NULL")
    .run(req.params.inviteId, req.org.id);
  if (!r.changes) return notFound(res, "Invitation");
  res.json({ success: true });
});

function findInvite(token) {
  if (!token || token.length > 80) return null;
  const inv = db.prepare("SELECT * FROM invitations WHERE token_hash = ?").get(hashSecret(token));
  if (!inv || inv.accepted_at || inv.revoked_at || inv.expires_at <= new Date().toISOString()) return null;
  return inv;
}

router.get("/invitations/:token", (req, res) => {
  const inv = findInvite(req.params.token);
  if (!inv) return fail(res, 404, "This invitation is invalid, used or expired. Ask for a new one.");
  const org = db.prepare("SELECT name, type FROM organizations WHERE id = ? AND deleted_at IS NULL").get(inv.organization_id);
  if (!org) return fail(res, 404, "This company no longer exists.");
  const user = getUserById(req.account.id);
  const matches = (inv.email && inv.email === user.email) || (inv.phone && inv.phone === user.phone);
  res.json({ data: { organization: org.name, type: org.type, role: inv.role, matchesAccount: Boolean(matches), sentTo: inv.email || maskPhone(inv.phone) } });
});

router.post("/invitations/:token/accept", (req, res) => {
  const inv = findInvite(req.params.token);
  if (!inv) return fail(res, 404, "This invitation is invalid, used or expired. Ask for a new one.");
  const user = getUserById(req.account.id);
  const matches = (inv.email && inv.email === user.email) || (inv.phone && inv.phone === user.phone);
  if (!matches) return fail(res, 403, "This invitation was sent to a different email or mobile number. Log in with that account.");
  const org = db.prepare("SELECT * FROM organizations WHERE id = ? AND deleted_at IS NULL").get(inv.organization_id);
  if (!org) return fail(res, 404, "This company no longer exists.");
  db.transaction(() => {
    db.prepare(
      `INSERT INTO organization_members (organization_id, user_id, role, status) VALUES (?, ?, ?, 'active')
       ON CONFLICT (organization_id, user_id) DO UPDATE SET role = excluded.role, status = 'active'`
    ).run(org.id, user.id, inv.role);
    db.prepare("UPDATE invitations SET accepted_at = datetime('now'), accepted_by = ? WHERE id = ?").run(user.id, inv.id);
    // Team members work as agents (agency) or sales (developer) in the dashboard.
    db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'agent')").run(user.id);
  })();
  notify(inv.invited_by, "team", `${user.name} joined ${org.name}`, `Role: ${inv.role}`, "/team");
  audit(req, "org.joined", { entity: "organization", entityId: org.id, meta: { role: inv.role } });
  res.json({ data: me(req) });
});

// ---------------------------------------------------------------- members

function loadMember(req, res, next) {
  const m = db
    .prepare("SELECT * FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = 'active'")
    .get(req.org.id, req.params.userId);
  if (!m) return notFound(res, "Member");
  if (m.role === "owner") return fail(res, 403, "The company owner cannot be changed or removed.");
  if (m.role === "admin" && req.orgRole !== "owner") return fail(res, 403, "Only the owner can change admins.");
  req.member = m;
  next();
}

router.patch("/organizations/:id/members/:userId", loadOrg, adminOnly, loadMember, (req, res) => {
  const role = String(req.body?.role || "");
  if (!MEMBER_ROLES.includes(role)) return fail(res, 400, "Choose a role.");
  if (role === "admin" && req.orgRole !== "owner") return fail(res, 403, "Only the owner can make admins.");
  db.prepare("UPDATE organization_members SET role = ? WHERE organization_id = ? AND user_id = ?").run(role, req.org.id, req.member.user_id);
  audit(req, "org.member_role", { entity: "organization", entityId: req.org.id, meta: { userId: req.member.user_id, role } });
  res.json({ success: true });
});

function removeMember(orgId, userId) {
  db.transaction(() => {
    db.prepare("UPDATE organization_members SET status = 'removed' WHERE organization_id = ? AND user_id = ?").run(orgId, userId);
    // Their open leads go back to the company pool for reassignment.
    db.prepare("UPDATE leads SET assigned_to = NULL, updated_at = datetime('now') WHERE organization_id = ? AND assigned_to = ?").run(orgId, userId);
    db.prepare(
      `UPDATE follow_ups SET assigned_to = NULL WHERE assigned_to = ? AND done_at IS NULL
       AND lead_id IN (SELECT id FROM leads WHERE organization_id = ?)`
    ).run(userId, orgId);
    db.prepare(
      `UPDATE site_visits SET assigned_to = NULL WHERE assigned_to = ? AND status = 'scheduled'
       AND lead_id IN (SELECT id FROM leads WHERE organization_id = ?)`
    ).run(userId, orgId);
  })();
}

router.delete("/organizations/:id/members/:userId", loadOrg, adminOnly, loadMember, (req, res) => {
  removeMember(req.org.id, req.member.user_id);
  notify(req.member.user_id, "team", `You were removed from ${req.org.name}`, "", "/");
  audit(req, "org.member_removed", { entity: "organization", entityId: req.org.id, meta: { userId: req.member.user_id } });
  res.json({ success: true });
});

router.post("/organizations/:id/leave", loadOrg, (req, res) => {
  if (req.orgRole === "owner") return fail(res, 400, "The owner cannot leave the company.");
  removeMember(req.org.id, req.account.id);
  audit(req, "org.left", { entity: "organization", entityId: req.org.id });
  res.json({ data: me(req) });
});

// ---------------------------------------------------------------- verification (RERA / company)

router.get("/verification", (req, res) => {
  const rows = db
    .prepare("SELECT id, kind, details, status, review_note, created_at, reviewed_at, organization_id FROM verification_requests WHERE user_id = ? ORDER BY created_at DESC")
    .all(req.account.id);
  res.json({ data: rows.map((r) => ({ ...r, details: JSON.parse(r.details || "{}") })) });
});

router.post("/verification", (req, res) => {
  const b = req.body || {};
  const orgId = b.organizationId || null;
  if (orgId && !isOrgAdmin(req.account.id, orgId)) return notFound(res, "Company");
  const reraNumber = str(b.reraNumber, 60);
  const reraState = str(b.reraState, 60);
  const documentUrl = /^\/uploads\/[A-Za-z0-9_-]+\.(webp|pdf)$/.test(b.documentUrl || "") ? b.documentUrl : "";
  if (documentUrl && !mayUseDocument(documentUrl, { userId: req.account.id })) return fail(res, 400, "Upload the document again.");
  if (reraNumber.length < 4) return fail(res, 400, "Enter your RERA registration number.", { fields: { reraNumber: "Required." } });
  const pending = db
    .prepare("SELECT 1 FROM verification_requests WHERE user_id = ? AND status = 'pending' AND IFNULL(organization_id,'') = ?")
    .get(req.account.id, orgId || "");
  if (pending) return fail(res, 409, "A verification request is already under review.");
  const id = nanoid();
  db.prepare(
    "INSERT INTO verification_requests (id, user_id, organization_id, kind, details, document_url) VALUES (?, ?, ?, 'rera', ?, ?)"
  ).run(id, req.account.id, orgId, JSON.stringify({ reraNumber, reraState }), documentUrl);
  audit(req, "verification.requested", { entity: "verification", entityId: id });
  res.status(201).json({ data: { id, status: "pending" } });
});

export default router;
