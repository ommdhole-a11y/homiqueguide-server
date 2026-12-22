// Phase 4 and 5: leads CRM, site visits and follow-ups. Every route that
// takes an id loads the row through LEAD_SCOPE first (404 if not visible).

import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../../db.js";
import { audit } from "../../lib/security.js";
import { normalizeEmail, normalizePhone } from "../../lib/validate.js";
import { LEAD_SCOPE, findLeadFor, canManageLead, assignableUsers, findPropertyFor, canEditProperty, isOrgManager } from "../../lib/access.js";
import { STAGES, STAGE_LABEL, ADMIN_STATUS, addActivity, findDuplicate } from "../../lib/leads.js";
import { notify } from "../../lib/notify.js";
import { hasEntitlement } from "../../lib/plans.js";
import { refreshListing } from "../../lib/trust/index.js";
import { fail, notFound, str, text, num, isoOrNull, oneOf, page, parseJson } from "./helpers.js";

const router = Router();
const NOTE_KINDS = ["note", "call", "whatsapp", "email", "meeting"];

const userName = (id) => (id ? db.prepare("SELECT name FROM users WHERE id = ?").get(id)?.name || "" : "");

function mapLeadRow(l) {
  return {
    id: l.id,
    name: l.name,
    email: l.email,
    phone: l.phone,
    message: l.message,
    source: l.source,
    interest: l.interest,
    budget: l.budget,
    stage: l.stage,
    stageLabel: STAGE_LABEL[l.stage] || l.stage,
    score: hasEntitlement(l.owner_user_id || l.assigned_to || "", "ai_lead_score") ? l.score : "",
    scoreReason: l.score_reason,
    propertyId: l.property_id,
    propertyTitle: l.property_title || "",
    propertySlug: l.property_slug || "",
    propertyCover: l.property_cover || "",
    propertyPrice: l.property_price ?? null,
    propertyPurpose: l.property_purpose || "",
    propertyPlace: [l.property_locality, l.property_city].filter(Boolean).join(", "),
    propertyLive: l.property_status === "Active",
    nextDueAt: l.next_due || null,
    openFollowUps: l.open_followups || 0,
    projectId: l.project_id,
    projectName: l.project_name || "",
    organizationId: l.organization_id,
    assignedTo: l.assigned_to,
    assignedName: l.assigned_name || "",
    fromPartner: Boolean(l.partner_user_id),
    nextFollowUpAt: l.next_follow_up_at,
    createdAt: l.created_at,
    updatedAt: l.updated_at || l.created_at,
  };
}

const LIST_SELECT = `SELECT l.*, p.title AS property_title, p.slug AS property_slug, p.price AS property_price,
    p.purpose AS property_purpose, p.city AS property_city, p.locality AS property_locality, p.status AS property_status,
    COALESCE(NULLIF(p.cover_url, ''), (SELECT m.url FROM property_media m WHERE m.property_id = p.id AND m.kind = 'image'
      ORDER BY m.sort_order, m.created_at LIMIT 1), '') AS property_cover,
    (SELECT MIN(f.due_at) FROM follow_ups f WHERE f.lead_id = l.id AND f.done_at IS NULL) AS next_due,
    (SELECT COUNT(*) FROM follow_ups f WHERE f.lead_id = l.id AND f.done_at IS NULL) AS open_followups,
    pr.name AS project_name, u.name AS assigned_name
  FROM leads l LEFT JOIN properties p ON p.id = l.property_id LEFT JOIN projects pr ON pr.id = l.project_id
  LEFT JOIN users u ON u.id = l.assigned_to`;

function filters(req) {
  const where = [LEAD_SCOPE];
  const params = { me: req.account.id };
  if (STAGES.includes(req.query.stage)) {
    where.push("l.stage = @stage");
    params.stage = req.query.stage;
  }
  if (req.query.propertyId) {
    where.push("l.property_id = @pid");
    params.pid = String(req.query.propertyId);
  }
  if (req.query.projectId) {
    where.push("l.project_id = @prj");
    params.prj = String(req.query.projectId);
  }
  if (req.query.assigned === "me") where.push("l.assigned_to = @me");
  if (req.query.assigned === "unassigned") where.push("l.assigned_to IS NULL");
  if (req.query.source) {
    where.push("l.source = @source");
    params.source = String(req.query.source).slice(0, 40);
  }
  if (req.query.q) {
    where.push("(l.name LIKE @q OR l.phone LIKE @q OR l.email LIKE @q)");
    params.q = `%${String(req.query.q).slice(0, 80)}%`;
  }
  return { sql: where.join(" AND "), params };
}

// ---------------------------------------------------------------- lists

router.get("/leads", (req, res) => {
  const { limit, offset, page: p } = page(req);
  const { sql, params } = filters(req);
  const total = db.prepare(`SELECT COUNT(*) n FROM leads l WHERE ${sql}`).get(params).n;
  const rows = db.prepare(`${LIST_SELECT} WHERE ${sql} ORDER BY COALESCE(l.updated_at, l.created_at) DESC LIMIT @limit OFFSET @offset`).all({ ...params, limit, offset });
  res.json({ data: rows.map(mapLeadRow), total, page: p, limit });
});

router.get("/leads/board", (req, res) => {
  const { sql, params } = filters(req);
  const rows = db.prepare(`${LIST_SELECT} WHERE ${sql} ORDER BY COALESCE(l.updated_at, l.created_at) DESC LIMIT 500`).all(params);
  const columns = STAGES.map((s) => ({ stage: s, label: STAGE_LABEL[s], leads: rows.filter((r) => r.stage === s).map(mapLeadRow) }));
  res.json({ data: columns, truncated: rows.length === 500 });
});

// ---------------------------------------------------------------- one lead

function loadLead(req, res, next) {
  const l = findLeadFor(req.account.id, req.params.id);
  if (!l) return notFound(res, "Lead");
  req.lead = l;
  next();
}

router.get("/leads/:id", loadLead, (req, res) => {
  const l = req.lead;
  const full = db.prepare(`${LIST_SELECT} WHERE l.id = ?`).get(l.id);
  const activities = db
    .prepare(
      `SELECT a.id, a.kind, a.body, a.meta, a.created_at, u.name AS actor FROM lead_activities a
       LEFT JOIN users u ON u.id = a.actor_id WHERE a.lead_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 200`
    )
    .all(l.id)
    .map((a) => ({ ...a, meta: parseJson(a.meta, {}) }));
  const visits = db.prepare("SELECT * FROM site_visits WHERE lead_id = ? ORDER BY scheduled_at DESC").all(l.id);
  const followUps = db.prepare("SELECT * FROM follow_ups WHERE lead_id = ? ORDER BY done_at IS NOT NULL, due_at").all(l.id);
  const manage = canManageLead(req.account.id, l);
  audit(req, "lead.viewed", { entity: "lead", entityId: l.id });
  res.json({
    data: {
      ...mapLeadRow(full),
      activities,
      visits: visits.map(mapVisit),
      followUps: followUps.map(mapFollowUp),
      canManage: manage,
      assignable: manage ? assignableUsers(l) : [],
      deal: db.prepare("SELECT * FROM deals WHERE lead_id = ?").get(l.id) || null,
    },
  });
});

// Manual lead (walk-in, phone call, referral) for one of my listings or none.
router.post("/leads", (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80);
  const phone = normalizePhone(b.phone);
  const email = b.email ? normalizeEmail(b.email) : "";
  const errors = {};
  if (name.length < 2) errors.name = "Enter the name.";
  if (!phone) errors.phone = "Enter a valid mobile number.";
  if (b.email && !email) errors.email = "Enter a valid email.";
  let property = null;
  if (b.propertyId) {
    property = findPropertyFor(req.account.id, b.propertyId);
    if (!property || !canEditProperty(req.account.id, property)) errors.propertyId = "Choose one of your listings.";
  }
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });
  if (property) {
    const dupe = findDuplicate({ phone, propertyId: property.id });
    if (dupe && findLeadFor(req.account.id, dupe.id)) return fail(res, 409, "This person already enquired about this listing.", { leadId: dupe.id });
  }
  const id = nanoid();
  const orgId = property?.organization_id || null;
  db.prepare(
    `INSERT INTO leads (id, name, email, phone, interest, region, status, message, source, date, property_id, owner_user_id,
       organization_id, assigned_to, stage, budget, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'New', ?, ?, date('now'), ?, ?, ?, ?, 'new', ?, datetime('now'))`
  ).run(
    id, name, email || "", phone, oneOf(b.interest, ["buying", "renting", "selling", "investing"], "buying"),
    property?.region || "India", text(b.message, 2000), oneOf(b.source, ["walk_in", "phone", "referral", "social", "other"], "other"),
    property?.id || null, orgId ? null : req.account.id, orgId, req.account.id, str(b.budget, 60)
  );
  addActivity(id, req.account.id, "created", text(b.message, 2000), { manual: true });
  audit(req, "lead.created", { entity: "lead", entityId: id });
  res.status(201).json({ data: mapLeadRow(db.prepare(`${LIST_SELECT} WHERE l.id = ?`).get(id)) });
});

router.patch("/leads/:id", loadLead, (req, res) => {
  const l = req.lead;
  const b = req.body || {};
  if (b.stage !== undefined) {
    if (!STAGES.includes(b.stage)) return fail(res, 400, "Unknown stage.");
    if (b.stage !== l.stage) {
      db.prepare("UPDATE leads SET stage = ?, status = ? WHERE id = ?").run(b.stage, ADMIN_STATUS[b.stage], l.id);
      addActivity(l.id, req.account.id, "stage", `${STAGE_LABEL[l.stage]} → ${STAGE_LABEL[b.stage]}`, { from: l.stage, to: b.stage });
    }
  }
  if (b.budget !== undefined) db.prepare("UPDATE leads SET budget = ? WHERE id = ?").run(str(b.budget, 60), l.id);
  if (b.interest !== undefined) {
    db.prepare("UPDATE leads SET interest = ? WHERE id = ?").run(oneOf(b.interest, ["buying", "renting", "selling", "investing"], l.interest), l.id);
  }
  db.prepare("UPDATE leads SET updated_at = datetime('now') WHERE id = ?").run(l.id);
  res.json({ data: mapLeadRow(db.prepare(`${LIST_SELECT} WHERE l.id = ?`).get(l.id)) });
});

router.post("/leads/:id/assign", loadLead, (req, res) => {
  const l = req.lead;
  if (!canManageLead(req.account.id, l)) return fail(res, 403, "Only the listing owner or a company manager can assign leads.");
  const to = req.body?.userId || null;
  if (to && !assignableUsers(l).some((u) => u.id === to)) return fail(res, 400, "This person cannot be assigned this lead.");
  db.prepare("UPDATE leads SET assigned_to = ? WHERE id = ?").run(to, l.id);
  db.prepare("UPDATE follow_ups SET assigned_to = ? WHERE lead_id = ? AND done_at IS NULL").run(to, l.id);
  db.prepare("UPDATE site_visits SET assigned_to = ? WHERE lead_id = ? AND status = 'scheduled'").run(to, l.id);
  addActivity(l.id, req.account.id, "assign", to ? `Assigned to ${userName(to)}` : "Unassigned", { to });
  if (to && to !== req.account.id) notify(to, "lead_assigned", `Lead assigned: ${l.name}`, "", `/leads/${l.id}`);
  audit(req, "lead.assigned", { entity: "lead", entityId: l.id, meta: { to } });
  res.json({ success: true });
});

router.post("/leads/:id/notes", loadLead, (req, res) => {
  const body = text(req.body?.body, 2000);
  const kind = oneOf(req.body?.kind, NOTE_KINDS, "note");
  if (!body) return fail(res, 400, "Write a note.");
  addActivity(req.lead.id, req.account.id, kind, body);
  if (req.lead.stage === "new" && kind !== "note") {
    db.prepare("UPDATE leads SET stage = 'contacted', status = 'Contacted' WHERE id = ?").run(req.lead.id);
    addActivity(req.lead.id, req.account.id, "stage", "New → Contacted", { from: "new", to: "contacted", auto: true });
  }
  res.status(201).json({ success: true });
});

router.delete("/leads/:id", loadLead, (req, res) => {
  if (!canManageLead(req.account.id, req.lead)) return fail(res, 403, "Only the listing owner or a company manager can delete leads.");
  db.prepare("UPDATE leads SET deleted_at = datetime('now') WHERE id = ?").run(req.lead.id);
  audit(req, "lead.deleted", { entity: "lead", entityId: req.lead.id });
  res.json({ success: true });
});

// Closed deal and brokerage (agents / agencies).
router.post("/leads/:id/deal", loadLead, (req, res) => {
  const l = req.lead;
  const dealValue = num(req.body?.dealValue);
  const brokerage = num(req.body?.brokerage);
  if (!dealValue || brokerage === undefined) return fail(res, 400, "Enter the deal value and brokerage.");
  const existing = db.prepare("SELECT id FROM deals WHERE lead_id = ?").get(l.id);
  if (existing) {
    db.prepare("UPDATE deals SET deal_value = ?, brokerage = ? WHERE id = ?").run(dealValue, brokerage ?? 0, existing.id);
  } else {
    db.prepare("INSERT INTO deals (id, lead_id, organization_id, agent_user_id, deal_value, brokerage) VALUES (?, ?, ?, ?, ?, ?)").run(
      nanoid(), l.id, l.organization_id, l.assigned_to || req.account.id, dealValue, brokerage ?? 0
    );
  }
  db.prepare("UPDATE leads SET stage = 'won', status = 'Closed' WHERE id = ?").run(l.id);
  addActivity(l.id, req.account.id, "deal", `Deal closed: ${dealValue}`, { dealValue, brokerage });
  res.json({ success: true });
});

// ---------------------------------------------------------------- site visits

function mapVisit(v) {
  return {
    id: v.id,
    leadId: v.lead_id,
    leadName: v.lead_name,
    leadPhone: v.lead_phone,
    propertyId: v.property_id,
    propertyTitle: v.property_title,
    scheduledAt: v.scheduled_at,
    status: v.status,
    notes: v.notes,
    outcome: v.outcome,
    assignedTo: v.assigned_to,
    assignedName: v.assigned_name,
    mode: v.mode,
    videoLink: v.video_link,
  };
}

router.post("/leads/:id/visits", loadLead, (req, res) => {
  const l = req.lead;
  const at = isoOrNull(req.body?.scheduledAt);
  if (!at) return fail(res, 400, "Choose the date and time.", { fields: { scheduledAt: "Required." } });
  if (Date.parse(at) < Date.now() - 3600_000) return fail(res, 400, "Choose a time in the future.", { fields: { scheduledAt: "In the past." } });
  const id = nanoid();
  const assignee = l.assigned_to || req.account.id;
  db.prepare(
    "INSERT INTO site_visits (id, lead_id, property_id, scheduled_at, notes, assigned_to, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, l.id, l.property_id, at, text(req.body?.notes, 1000), assignee, req.account.id);
  if (["new", "contacted", "qualified"].includes(l.stage)) {
    db.prepare("UPDATE leads SET stage = 'visit_scheduled', status = 'Qualified' WHERE id = ?").run(l.id);
  }
  addActivity(l.id, req.account.id, "visit", `Site visit scheduled for ${at}`, { visitId: id, at });
  if (assignee !== req.account.id) notify(assignee, "visit_scheduled", `Site visit with ${l.name}`, at, "/visits");
  res.status(201).json({ data: { id } });
});

function loadVisit(req, res, next) {
  const v = db.prepare("SELECT * FROM site_visits WHERE id = ?").get(req.params.id);
  if (!v || !findLeadFor(req.account.id, v.lead_id)) return notFound(res, "Site visit");
  req.visit = v;
  next();
}

router.get("/visits", (req, res) => {
  const range = oneOf(req.query.range, ["upcoming", "past", "all"], "upcoming");
  const now = new Date().toISOString();
  const cond = range === "upcoming" ? "AND v.scheduled_at >= @from AND v.status = 'scheduled'" : range === "past" ? "AND (v.scheduled_at < @now OR v.status <> 'scheduled')" : "";
  const rows = db
    .prepare(
      `SELECT v.*, l.name AS lead_name, l.phone AS lead_phone, p.title AS property_title, u.name AS assigned_name
       FROM site_visits v JOIN leads l ON l.id = v.lead_id LEFT JOIN properties p ON p.id = v.property_id
       LEFT JOIN users u ON u.id = v.assigned_to
       WHERE ${LEAD_SCOPE} ${cond} ORDER BY v.scheduled_at ${range === "past" ? "DESC" : "ASC"} LIMIT 300`
    )
    .all({ me: req.account.id, now, from: new Date(Date.now() - 2 * 3600_000).toISOString() });
  res.json({ data: rows.map(mapVisit) });
});

router.patch("/visits/:id", loadVisit, (req, res) => {
  const v = req.visit;
  const b = req.body || {};
  const status = b.status === undefined ? v.status : oneOf(b.status, ["scheduled", "completed", "cancelled", "no_show"], null);
  if (!status) return fail(res, 400, "Unknown status.");
  const at = b.scheduledAt === undefined ? v.scheduled_at : isoOrNull(b.scheduledAt);
  if (!at) return fail(res, 400, "Choose a valid date and time.");
  db.prepare("UPDATE site_visits SET status = ?, scheduled_at = ?, outcome = ?, reminded_at = CASE WHEN ? <> scheduled_at THEN NULL ELSE reminded_at END, updated_at = datetime('now') WHERE id = ?").run(
    status, at, b.outcome === undefined ? v.outcome : text(b.outcome, 1000), at, v.id
  );
  if (status !== v.status) {
    addActivity(v.lead_id, req.account.id, "visit", `Site visit ${status.replace("_", " ")}${b.outcome ? `: ${text(b.outcome, 300)}` : ""}`, { visitId: v.id, status });
    if (status === "completed") {
      db.prepare("UPDATE leads SET stage = 'visit_done' WHERE id = ? AND stage IN ('new','contacted','qualified','visit_scheduled')").run(v.lead_id);
      if (v.property_id) refreshListing(v.property_id);
    }
    // A cancelled visit frees its time for someone else.
    if (status === "cancelled") db.prepare("UPDATE visit_slots SET visit_id = NULL WHERE visit_id = ?").run(v.id);
  } else if (at !== v.scheduled_at) {
    addActivity(v.lead_id, req.account.id, "visit", `Site visit moved to ${at}`, { visitId: v.id });
  }
  res.json({ success: true });
});

// ---------------------------------------------------------------- follow-ups

function mapFollowUp(f) {
  return {
    id: f.id,
    leadId: f.lead_id,
    leadName: f.lead_name,
    leadPhone: f.lead_phone,
    propertyTitle: f.property_title || "",
    propertyCover: f.property_cover || "",
    dueAt: f.due_at,
    note: f.note,
    done: Boolean(f.done_at),
    doneAt: f.done_at,
    assignedTo: f.assigned_to,
  };
}

function refreshNextFollowUp(leadId) {
  const next = db.prepare("SELECT MIN(due_at) d FROM follow_ups WHERE lead_id = ? AND done_at IS NULL").get(leadId).d;
  db.prepare("UPDATE leads SET next_follow_up_at = ? WHERE id = ?").run(next, leadId);
}

router.post("/leads/:id/follow-ups", loadLead, (req, res) => {
  const due = isoOrNull(req.body?.dueAt);
  if (!due) return fail(res, 400, "Choose when to follow up.", { fields: { dueAt: "Required." } });
  const id = nanoid();
  db.prepare("INSERT INTO follow_ups (id, lead_id, due_at, note, assigned_to, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(
    id, req.lead.id, due, text(req.body?.note, 500), req.lead.assigned_to || req.account.id, req.account.id
  );
  refreshNextFollowUp(req.lead.id);
  addActivity(req.lead.id, req.account.id, "followup", `Follow-up set for ${due}`, { followUpId: id, due });
  res.status(201).json({ data: { id } });
});

router.get("/follow-ups", (req, res) => {
  const bucket = oneOf(req.query.bucket, ["overdue", "today", "upcoming", "done"], "today");
  // tzOffset is the browser's Date.getTimezoneOffset() (IST = -330), so
  // "today" means the user's own calendar day.
  const tz = Math.max(-840, Math.min(840, Number(req.query.tzOffset) || 0));
  const local = new Date(Date.now() - tz * 60_000);
  const dayStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + tz * 60_000);
  const dayEnd = new Date(dayStart.getTime() + 864e5);
  const cond = {
    overdue: "f.done_at IS NULL AND f.due_at < @dayStart",
    today: "f.done_at IS NULL AND f.due_at >= @dayStart AND f.due_at < @dayEnd",
    upcoming: "f.done_at IS NULL AND f.due_at >= @dayEnd",
    done: "f.done_at IS NOT NULL",
  }[bucket];
  const rows = db
    .prepare(
      `SELECT f.*, l.name AS lead_name, l.phone AS lead_phone, p.title AS property_title,
         COALESCE(NULLIF(p.cover_url, ''), (SELECT m.url FROM property_media m WHERE m.property_id = p.id AND m.kind = 'image'
           ORDER BY m.sort_order, m.created_at LIMIT 1), '') AS property_cover
       FROM follow_ups f JOIN leads l ON l.id = f.lead_id LEFT JOIN properties p ON p.id = l.property_id
       WHERE ${LEAD_SCOPE} AND (f.assigned_to = @me OR f.assigned_to IS NULL OR l.owner_user_id = @me
         OR l.organization_id IN (SELECT organization_id FROM organization_members WHERE user_id = @me AND status='active' AND role IN ('owner','admin','manager')))
         AND ${cond}
       ORDER BY ${bucket === "done" ? "f.done_at DESC" : "f.due_at"} LIMIT 300`
    )
    .all({ me: req.account.id, dayStart: dayStart.toISOString(), dayEnd: dayEnd.toISOString() });
  res.json({ data: rows.map(mapFollowUp) });
});

router.patch("/follow-ups/:id", (req, res) => {
  const f = db.prepare("SELECT * FROM follow_ups WHERE id = ?").get(req.params.id);
  if (!f || !findLeadFor(req.account.id, f.lead_id)) return notFound(res, "Follow-up");
  const done = Boolean(req.body?.done);
  db.prepare("UPDATE follow_ups SET done_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id = ?").run(done ? 1 : 0, f.id);
  refreshNextFollowUp(f.lead_id);
  if (done) addActivity(f.lead_id, req.account.id, "followup", `Follow-up done${f.note ? `: ${f.note}` : ""}`, { followUpId: f.id });
  res.json({ success: true });
});

// ---------------------------------------------------------------- buyer side

// Enquiries the signed-in buyer made (only what a buyer should see).
router.get("/enquiries", (req, res) => {
  const rows = db
    .prepare(
      `SELECT l.id, l.stage, l.message, l.created_at, p.title, p.slug, p.region, p.cover_url, p.price, p.city, p.locality
       FROM leads l LEFT JOIN properties p ON p.id = l.property_id
       WHERE l.buyer_user_id = ? AND l.deleted_at IS NULL ORDER BY l.created_at DESC LIMIT 200`
    )
    .all(req.account.id);
  const visits = db
    .prepare(
      `SELECT v.lead_id, v.scheduled_at, v.status FROM site_visits v JOIN leads l ON l.id = v.lead_id
       WHERE l.buyer_user_id = ? AND l.deleted_at IS NULL ORDER BY v.scheduled_at`
    )
    .all(req.account.id);
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      status: r.stage === "won" ? "closed" : r.stage === "lost" ? "closed" : r.stage === "new" ? "sent" : "in_progress",
      message: r.message,
      createdAt: r.created_at,
      property: r.title ? { title: r.title, slug: r.slug, region: r.region, coverUrl: r.cover_url, price: r.price, city: r.city, locality: r.locality } : null,
      visits: visits.filter((v) => v.lead_id === r.id).map((v) => ({ scheduledAt: v.scheduled_at, status: v.status })),
    })),
  });
});

router.get("/saved", (req, res) => {
  const rows = db
    .prepare(
      `SELECT p.id, p.title, p.slug, p.region, p.cover_url, p.price, p.purpose, p.city, p.locality, p.bhk, p.status,
         p.moderation_status, p.paused, p.deleted_at, s.created_at AS saved_at
       FROM saved_properties s JOIN properties p ON p.id = s.property_id WHERE s.user_id = ? ORDER BY s.created_at DESC`
    )
    .all(req.account.id);
  res.json({
    data: rows.map((r) => ({
      id: r.id,
      title: r.title,
      slug: r.slug,
      region: r.region,
      coverUrl: r.cover_url,
      price: r.price,
      purpose: r.purpose,
      city: r.city,
      locality: r.locality,
      bhk: r.bhk,
      available: !r.deleted_at && r.status === "Active" && !r.paused,
      savedAt: r.saved_at,
    })),
  });
});

router.post("/saved", (req, res) => {
  const p = db.prepare("SELECT id FROM properties WHERE id = ? AND status = 'Active' AND deleted_at IS NULL").get(String(req.body?.propertyId || ""));
  if (!p) return notFound(res, "Listing");
  db.prepare("INSERT OR IGNORE INTO saved_properties (user_id, property_id) VALUES (?, ?)").run(req.account.id, p.id);
  res.status(201).json({ success: true });
});

router.get("/saved/ids", (req, res) => {
  res.json({ data: db.prepare("SELECT property_id FROM saved_properties WHERE user_id = ?").all(req.account.id).map((r) => r.property_id) });
});

router.delete("/saved/:propertyId", (req, res) => {
  db.prepare("DELETE FROM saved_properties WHERE user_id = ? AND property_id = ?").run(req.account.id, req.params.propertyId);
  res.json({ success: true });
});

export { isOrgManager };
export default router;
