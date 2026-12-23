// Who may see or change what. Every dashboard route asks these helpers on the
// server; the UI only hides buttons. A row the caller may not see is reported
// as 404, so guessing ids reveals nothing (IDOR protection).

import db from "../db.js";

export const ORG_MANAGER_ROLES = ["owner", "admin", "manager"];
export const ORG_ADMIN_ROLES = ["owner", "admin"];

export function memberships(userId) {
  return db
    .prepare(
      `SELECT m.organization_id AS id, m.role, o.type, o.name, o.logo_url, o.verified_at
       FROM organization_members m JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = ? AND m.status = 'active' AND o.deleted_at IS NULL
       ORDER BY m.created_at`
    )
    .all(userId);
}

export function orgRole(userId, orgId) {
  if (!orgId) return null;
  const row = db
    .prepare(
      `SELECT m.role FROM organization_members m JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = ? AND m.organization_id = ? AND m.status = 'active' AND o.deleted_at IS NULL`
    )
    .get(userId, orgId);
  return row?.role || null;
}

export const isOrgManager = (userId, orgId) => ORG_MANAGER_ROLES.includes(orgRole(userId, orgId));
export const isOrgAdmin = (userId, orgId) => ORG_ADMIN_ROLES.includes(orgRole(userId, orgId));

// ---------------------------------------------------------------- properties

// Listings the user may see in the dashboard: their own, plus every listing of
// an organization they belong to.
export const PROPERTY_SCOPE = `(p.deleted_at IS NULL AND (
  p.owner_user_id = @me OR p.created_by = @me OR
  p.organization_id IN (SELECT organization_id FROM organization_members WHERE user_id = @me AND status = 'active')
))`;

export function canEditProperty(userId, p) {
  if (!p || p.deleted_at) return false;
  if (p.organization_id) {
    // Org listing: managers, or the member who created it while still a member.
    const role = orgRole(userId, p.organization_id);
    return ORG_MANAGER_ROLES.includes(role) || (role && p.created_by === userId);
  }
  return p.owner_user_id === userId;
}

export function findPropertyFor(userId, id) {
  return db.prepare(`SELECT p.* FROM properties p WHERE p.id = @id AND ${PROPERTY_SCOPE}`).get({ id, me: userId }) || null;
}

// ---------------------------------------------------------------- leads

// Lead visibility (see PLATFORM_ROADMAP.md section 4):
// - individual listing owner (owner_user_id)
// - the person the lead is assigned to
// - the channel partner who registered it
// - owner/admin/manager of the organization that owns it
export const LEAD_SCOPE = `(l.deleted_at IS NULL AND (
  l.owner_user_id = @me OR l.assigned_to = @me OR l.partner_user_id = @me OR
  l.organization_id IN (SELECT organization_id FROM organization_members
                        WHERE user_id = @me AND status = 'active' AND role IN ('owner','admin','manager'))
))`;

export function findLeadFor(userId, id) {
  return db.prepare(`SELECT l.* FROM leads l WHERE l.id = @id AND ${LEAD_SCOPE}`).get({ id, me: userId }) || null;
}

// Reassigning needs the listing owner or an organization manager.
export function canManageLead(userId, lead) {
  if (!lead) return false;
  if (lead.organization_id) return isOrgManager(userId, lead.organization_id);
  return lead.owner_user_id === userId;
}

// People a lead may be assigned to: active members of the lead's organization,
// or only the owner for an individual listing.
export function assignableUsers(lead) {
  if (lead.organization_id) {
    return db
      .prepare(
        `SELECT u.id, u.name, m.role FROM organization_members m JOIN users u ON u.id = m.user_id
         WHERE m.organization_id = ? AND m.status = 'active' AND u.deleted_at IS NULL ORDER BY u.name`
      )
      .all(lead.organization_id);
  }
  if (!lead.owner_user_id) return [];
  return db.prepare("SELECT id, name, 'owner' AS role FROM users WHERE id = ?").all(lead.owner_user_id);
}
