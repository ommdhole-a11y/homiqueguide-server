// Creating and routing leads. Ownership is fixed when the enquiry arrives:
// - company listing / project -> the company; assigned by its routing rule
// - individual listing        -> the listing owner
// - admin-created listing      -> admin lead list only
// Same phone + same property within DUPLICATE_DAYS adds to the existing lead.

import { nanoid } from "nanoid";
import { builderContact } from "./builders.js";
import db from "../db.js";
import { notify } from "./notify.js";

export const STAGES = ["new", "contacted", "qualified", "visit_scheduled", "visit_done", "negotiation", "won", "lost"];
export const STAGE_LABEL = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  visit_scheduled: "Visit scheduled",
  visit_done: "Visit done",
  negotiation: "Negotiation",
  won: "Won",
  lost: "Lost",
};
export const DUPLICATE_DAYS = 30;

// Admin lead list keeps its own simple status; keep it in step with the stage.
export const ADMIN_STATUS = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  visit_scheduled: "Qualified",
  visit_done: "Qualified",
  negotiation: "Qualified",
  won: "Closed",
  lost: "Lost",
};

export function addActivity(leadId, actorId, kind, body = "", meta = {}) {
  db.prepare("INSERT INTO lead_activities (lead_id, actor_id, kind, body, meta) VALUES (?, ?, ?, ?, ?)").run(
    leadId,
    actorId || null,
    kind,
    String(body).slice(0, 2000),
    JSON.stringify(meta)
  );
  db.prepare("UPDATE leads SET updated_at = datetime('now') WHERE id = ?").run(leadId);
}

function activeMember(orgId, userId) {
  return Boolean(
    userId &&
      db.prepare("SELECT 1 FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = 'active'").get(orgId, userId)
  );
}

// Picks the assignee inside a company according to its routing rule.
export function pickAssignee(orgId, preferredUserId) {
  const org = db.prepare("SELECT * FROM organizations WHERE id = ?").get(orgId);
  if (!org) return null;
  if (org.lead_routing === "manual") return null;
  if (org.lead_routing === "listing_owner") return activeMember(orgId, preferredUserId) ? preferredUserId : null;
  // round_robin across agents and managers
  const pool = db
    .prepare(
      `SELECT user_id FROM organization_members WHERE organization_id = ? AND status = 'active' AND role IN ('agent','manager')
       ORDER BY created_at, user_id`
    )
    .all(orgId)
    .map((r) => r.user_id);
  if (!pool.length) return activeMember(orgId, preferredUserId) ? preferredUserId : null;
  const next = pool[org.routing_cursor % pool.length];
  db.prepare("UPDATE organizations SET routing_cursor = routing_cursor + 1 WHERE id = ?").run(orgId);
  return next;
}

function orgManagers(orgId) {
  return db
    .prepare("SELECT user_id FROM organization_members WHERE organization_id = ? AND status = 'active' AND role IN ('owner','admin','manager')")
    .all(orgId)
    .map((r) => r.user_id);
}

export function findDuplicate({ phone, propertyId, projectId }) {
  if (!phone || (!propertyId && !projectId)) return null;
  const since = new Date(Date.now() - DUPLICATE_DAYS * 864e5).toISOString().replace("T", " ").slice(0, 19);
  return (
    db
      .prepare(
        `SELECT * FROM leads WHERE phone = ? AND deleted_at IS NULL AND created_at >= ?
         AND ${propertyId ? "property_id = ?" : "project_id = ?"} ORDER BY created_at DESC LIMIT 1`
      )
      .get(phone, since, propertyId || projectId) || null
  );
}

// Creates (or merges into) a lead for a listing. Returns { lead, duplicate }.
export function createListingLead({ property, name, email, phone, message, source, buyerUserId, region, interest, budget }) {
  const dupe = findDuplicate({ phone, propertyId: property.id });
  if (dupe) {
    addActivity(dupe.id, buyerUserId, "duplicate", message || "Enquired again", { source });
    if (buyerUserId && !dupe.buyer_user_id) db.prepare("UPDATE leads SET buyer_user_id = ? WHERE id = ?").run(buyerUserId, dupe.id);
    const who = dupe.assigned_to || dupe.owner_user_id;
    if (who) notify(who, "lead_new", `${dupe.name} enquired again`, property.title, `/leads/${dupe.id}`);
    return { lead: dupe, duplicate: true };
  }

  let ownerUserId = null;
  let orgId = null;
  let assignedTo = null;
  const builder = builderContact(property); // keeps the enquiry for the builder
  if (builder) ownerUserId = assignedTo = builder.user_id;
  if (property.organization_id) {
    orgId = property.organization_id;
    assignedTo = pickAssignee(orgId, property.created_by);
  } else if (property.owner_user_id) {
    ownerUserId = property.owner_user_id;
    assignedTo = property.owner_user_id;
  }

  const id = nanoid();
  db.prepare(
    `INSERT INTO leads (id, name, email, phone, interest, region, status, message, source, date, property_id, owner_user_id,
       organization_id, assigned_to, buyer_user_id, stage, budget, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'New', ?, ?, date('now'), ?, ?, ?, ?, ?, 'new', ?, datetime('now'))`
  ).run(id, name, email || "", phone, interest, region, message || "", source, property.id, ownerUserId, orgId, assignedTo, buyerUserId || null, budget || "");
  if (builder) db.prepare("UPDATE leads SET builder_id = ? WHERE id = ?").run(builder.id, id);
  addActivity(id, null, "created", message || "", { source });
  if (assignedTo) notify(assignedTo, "lead_new", `New enquiry from ${name}`, property.title, `/leads/${id}`);
  else if (orgId) for (const m of orgManagers(orgId)) notify(m, "lead_new", `New unassigned enquiry from ${name}`, property.title, `/leads/${id}`);
  return { lead: db.prepare("SELECT * FROM leads WHERE id = ?").get(id), duplicate: false };
}

// A channel partner registers a buyer for a developer project.
export function createProjectLead({ project, name, email, phone, message, budget, partnerUserId }) {
  const id = nanoid();
  const assignedTo = pickAssignee(project.organization_id, null);
  db.prepare(
    `INSERT INTO leads (id, name, email, phone, interest, region, status, message, source, date, project_id,
       organization_id, assigned_to, partner_user_id, stage, budget, updated_at)
     VALUES (?, ?, ?, ?, 'buying', 'India', 'New', ?, 'channel_partner', date('now'), ?, ?, ?, ?, 'new', ?, datetime('now'))`
  ).run(id, name, email || "", phone, message || "", project.id, project.organization_id, assignedTo, partnerUserId, budget || "");
  addActivity(id, partnerUserId, "created", message || "", { source: "channel_partner", project: project.name });
  const targets = assignedTo ? [assignedTo] : orgManagers(project.organization_id);
  for (const t of targets) notify(t, "lead_new", `Partner lead: ${name}`, project.name, `/leads/${id}`);
  return db.prepare("SELECT * FROM leads WHERE id = ?").get(id);
}

// Someone using the WhatsApp bot: one lead per person for buying or renting and
// one for selling, so ten searches are ten lines on one lead, not ten leads.
export function addWhatsAppLead({ phone, name, interest, message, budget = "" }) {
  const since = new Date(Date.now() - DUPLICATE_DAYS * 864e5).toISOString().replace("T", " ").slice(0, 19);
  const old = db.prepare("SELECT id FROM leads WHERE phone = ? AND source = 'whatsapp_bot' AND property_id IS NULL AND (interest = 'selling') = ? AND deleted_at IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 1").get(phone, interest === "selling" ? 1 : 0, since);
  if (old) {
    addActivity(old.id, null, "whatsapp", message);
    db.prepare("UPDATE leads SET message = ?, interest = ?, name = ?, budget = CASE WHEN ? <> '' THEN ? ELSE budget END WHERE id = ?").run(message, interest, name, budget, budget, old.id);
    return old.id;
  }
  const id = nanoid();
  db.prepare(
    `INSERT INTO leads (id, name, email, phone, interest, region, status, message, source, date, stage, budget, updated_at)
     VALUES (?, ?, '', ?, ?, 'India', 'New', ?, 'whatsapp_bot', date('now'), 'new', ?, datetime('now'))`
  ).run(id, name, phone, interest, message, budget);
  addActivity(id, null, "created", message, { source: "whatsapp_bot" });
  return id;
}
