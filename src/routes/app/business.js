// Phases 7 and 8: agency team tools (performance, brokerage) and developer
// tools (projects, inventory, bookings).

import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../../db.js";
import { audit } from "../../lib/security.js";
import { normalizePhone } from "../../lib/validate.js";
import { orgRole, ORG_MANAGER_ROLES, ORG_ADMIN_ROLES } from "../../lib/access.js";
import { addActivity } from "../../lib/leads.js";
import { fail, notFound, str, text, num, oneOf, parseJson } from "./helpers.js";
import { mayShowPublicly } from "../../lib/privateFiles.js";

const router = Router();

function needOrg(roles, type) {
  return (req, res, next) => {
    const role = orgRole(req.account.id, req.params.orgId);
    if (!role) return notFound(res, "Company");
    const org = db.prepare("SELECT * FROM organizations WHERE id = ?").get(req.params.orgId);
    if (type && org.type !== type) return fail(res, 400, `This is only for ${type} companies.`);
    if (roles && !roles.includes(role)) return fail(res, 403, "Your company role does not allow this.");
    req.org = org;
    req.orgRole = role;
    next();
  };
}

// ---------------------------------------------------------------- agency: performance and brokerage

router.get("/organizations/:orgId/performance", needOrg(ORG_MANAGER_ROLES), (req, res) => {
  const since = req.query.days ? new Date(Date.now() - Math.min(Number(req.query.days) || 30, 3650) * 864e5).toISOString().replace("T", " ").slice(0, 19) : "1970-01-01";
  const rows = db
    .prepare(
      `SELECT u.id, u.name, m.role,
         (SELECT COUNT(*) FROM leads l WHERE l.organization_id = @org AND l.assigned_to = u.id AND l.deleted_at IS NULL AND l.created_at >= @since) AS leads,
         (SELECT COUNT(*) FROM leads l WHERE l.organization_id = @org AND l.assigned_to = u.id AND l.deleted_at IS NULL AND l.created_at >= @since AND l.stage <> 'new') AS contacted,
         (SELECT COUNT(*) FROM site_visits v JOIN leads l ON l.id = v.lead_id WHERE l.organization_id = @org AND v.assigned_to = u.id AND v.status = 'completed' AND v.scheduled_at >= @since) AS visits,
         (SELECT COUNT(*) FROM leads l WHERE l.organization_id = @org AND l.assigned_to = u.id AND l.deleted_at IS NULL AND l.created_at >= @since AND l.stage = 'won') AS won,
         (SELECT IFNULL(SUM(d.brokerage),0) FROM deals d WHERE d.organization_id = @org AND d.agent_user_id = u.id AND d.closed_at >= substr(@since,1,10)) AS brokerage,
         (SELECT COUNT(*) FROM follow_ups f JOIN leads l ON l.id = f.lead_id WHERE l.organization_id = @org AND f.assigned_to = u.id AND f.done_at IS NULL AND f.due_at < @now) AS overdue
       FROM organization_members m JOIN users u ON u.id = m.user_id
       WHERE m.organization_id = @org AND m.status = 'active' ORDER BY won DESC, leads DESC`
    )
    .all({ org: req.org.id, since, now: new Date().toISOString() });
  const unassigned = db.prepare("SELECT COUNT(*) n FROM leads WHERE organization_id = ? AND assigned_to IS NULL AND deleted_at IS NULL AND stage NOT IN ('won','lost')").get(req.org.id).n;
  res.json({
    data: {
      members: rows.map((r) => ({ ...r, conversion: r.leads ? Math.round((r.won / r.leads) * 1000) / 10 : 0 })),
      unassigned,
    },
  });
});

router.get("/organizations/:orgId/deals", needOrg(ORG_MANAGER_ROLES), (req, res) => {
  const rows = db
    .prepare(
      `SELECT d.*, l.name AS lead_name, u.name AS agent_name, p.title AS property_title FROM deals d
       JOIN leads l ON l.id = d.lead_id LEFT JOIN users u ON u.id = d.agent_user_id LEFT JOIN properties p ON p.id = l.property_id
       WHERE d.organization_id = ? ORDER BY d.closed_at DESC LIMIT 500`
    )
    .all(req.org.id);
  const totals = db
    .prepare("SELECT IFNULL(SUM(deal_value),0) value, IFNULL(SUM(brokerage),0) brokerage, IFNULL(SUM(CASE WHEN status='received' THEN brokerage END),0) received FROM deals WHERE organization_id = ?")
    .get(req.org.id);
  res.json({ data: { deals: rows, totals } });
});

router.patch("/organizations/:orgId/deals/:dealId", needOrg(ORG_ADMIN_ROLES), (req, res) => {
  const status = oneOf(req.body?.status, ["pending", "received"], null);
  if (!status) return fail(res, 400, "Unknown status.");
  const r = db.prepare("UPDATE deals SET status = ? WHERE id = ? AND organization_id = ?").run(status, req.params.dealId, req.org.id);
  if (!r.changes) return notFound(res, "Deal");
  res.json({ success: true });
});

// ---------------------------------------------------------------- developer: projects

function mapProject(p) {
  return {
    id: p.id,
    organizationId: p.organization_id,
    name: p.name,
    city: p.city,
    locality: p.locality,
    address: p.address,
    reraNumber: p.rera_number,
    status: p.status,
    possessionDate: p.possession_date,
    description: p.description,
    priceFrom: p.price_from,
    priceTo: p.price_to,
    amenities: parseJson(p.amenities, []),
    coverUrl: p.cover_url,
    units: p.units ?? undefined,
    available: p.available ?? undefined,
    booked: p.booked ?? undefined,
    sold: p.sold ?? undefined,
    createdAt: p.created_at,
  };
}

function projectFields(b) {
  const v = {
    name: str(b.name, 120),
    city: str(b.city, 80),
    locality: str(b.locality, 120),
    address: str(b.address, 300),
    rera_number: str(b.reraNumber, 60),
    status: oneOf(b.status, ["upcoming", "under_construction", "ready"], "under_construction"),
    possession_date: str(b.possessionDate, 20),
    description: text(b.description, 5000),
    price_from: num(b.priceFrom),
    price_to: num(b.priceTo),
    amenities: JSON.stringify((Array.isArray(b.amenities) ? b.amenities : []).map((a) => str(a, 60)).filter(Boolean).slice(0, 40)),
    cover_url: /^\/uploads\/[A-Za-z0-9_-]+\.webp$/.test(b.coverUrl || "") && mayShowPublicly(b.coverUrl) ? b.coverUrl : "",
  };
  const errors = {};
  if (v.name.length < 2) errors.name = "Enter the project name.";
  if (v.price_from === undefined) errors.priceFrom = "Enter a valid price.";
  if (v.price_to === undefined) errors.priceTo = "Enter a valid price.";
  if (v.price_from && v.price_to && v.price_from > v.price_to) errors.priceTo = "Must be more than the starting price.";
  return { v, errors };
}

const PROJECT_STATS = `SELECT pr.*,
  (SELECT COUNT(*) FROM project_units u WHERE u.project_id = pr.id) AS units,
  (SELECT COUNT(*) FROM project_units u WHERE u.project_id = pr.id AND u.status = 'available') AS available,
  (SELECT COUNT(*) FROM project_units u WHERE u.project_id = pr.id AND u.status = 'booked') AS booked,
  (SELECT COUNT(*) FROM project_units u WHERE u.project_id = pr.id AND u.status = 'sold') AS sold
  FROM projects pr`;

router.get("/organizations/:orgId/projects", needOrg(null, "developer"), (req, res) => {
  const rows = db.prepare(`${PROJECT_STATS} WHERE pr.organization_id = ? AND pr.deleted_at IS NULL ORDER BY pr.created_at DESC`).all(req.org.id);
  res.json({ data: rows.map(mapProject) });
});

router.post("/organizations/:orgId/projects", needOrg(ORG_MANAGER_ROLES, "developer"), (req, res) => {
  const { v, errors } = projectFields(req.body || {});
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });
  const id = nanoid();
  db.prepare(
    `INSERT INTO projects (id, organization_id, name, city, locality, address, rera_number, status, possession_date, description,
       price_from, price_to, amenities, cover_url, created_by)
     VALUES (@id, @org, @name, @city, @locality, @address, @rera_number, @status, @possession_date, @description,
       @price_from, @price_to, @amenities, @cover_url, @me)`
  ).run({ ...v, id, org: req.org.id, me: req.account.id });
  audit(req, "project.created", { entity: "project", entityId: id });
  res.status(201).json({ data: mapProject(db.prepare("SELECT * FROM projects WHERE id = ?").get(id)) });
});

function loadProject(roles) {
  return (req, res, next) => {
    const p = db.prepare("SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL").get(req.params.projectId);
    const role = p && orgRole(req.account.id, p.organization_id);
    if (!role) return notFound(res, "Project");
    if (roles && !roles.includes(role)) return fail(res, 403, "Your company role does not allow this.");
    req.project = p;
    req.orgRole = role;
    next();
  };
}

router.get("/projects/:projectId", loadProject(), (req, res) => {
  const p = db.prepare(`${PROJECT_STATS} WHERE pr.id = ?`).get(req.project.id);
  res.json({ data: mapProject(p) });
});

router.put("/projects/:projectId", loadProject(ORG_MANAGER_ROLES), (req, res) => {
  const { v, errors } = projectFields({ ...mapProject(req.project), ...(req.body || {}) });
  if (Object.keys(errors).length) return fail(res, 400, "Please fix the highlighted fields.", { fields: errors });
  db.prepare(
    `UPDATE projects SET name=@name, city=@city, locality=@locality, address=@address, rera_number=@rera_number, status=@status,
       possession_date=@possession_date, description=@description, price_from=@price_from, price_to=@price_to, amenities=@amenities,
       cover_url=@cover_url, updated_at=datetime('now') WHERE id=@id`
  ).run({ ...v, id: req.project.id });
  res.json({ data: mapProject(db.prepare(`${PROJECT_STATS} WHERE pr.id = ?`).get(req.project.id)) });
});

router.delete("/projects/:projectId", loadProject(ORG_ADMIN_ROLES), (req, res) => {
  const booked = db.prepare("SELECT COUNT(*) n FROM bookings WHERE project_id = ? AND status = 'booked'").get(req.project.id).n;
  if (booked) return fail(res, 409, "This project has active bookings and cannot be deleted.");
  db.prepare("UPDATE projects SET deleted_at = datetime('now') WHERE id = ?").run(req.project.id);
  audit(req, "project.deleted", { entity: "project", entityId: req.project.id });
  res.json({ success: true });
});

// ---------------------------------------------------------------- inventory

router.get("/projects/:projectId/units", loadProject(), (req, res) => {
  const rows = db.prepare("SELECT * FROM project_units WHERE project_id = ? ORDER BY tower, floor_no, unit_no").all(req.project.id);
  res.json({ data: rows });
});

// Adds a block of units: tower, floors from-to, units per floor.
router.post("/projects/:projectId/units/bulk", loadProject(ORG_MANAGER_ROLES), (req, res) => {
  const b = req.body || {};
  const tower = str(b.tower, 20);
  const fromFloor = num(b.fromFloor, { min: 0, max: 200, int: true });
  const toFloor = num(b.toFloor, { min: 0, max: 200, int: true });
  const perFloor = num(b.unitsPerFloor, { min: 1, max: 40, int: true });
  const bhk = num(b.bhk, { max: 20, int: true });
  const carpet = num(b.carpetArea, { max: 1e6 });
  const price = num(b.price);
  if (fromFloor == null || toFloor == null || !perFloor || toFloor < fromFloor) return fail(res, 400, "Enter valid floors and units per floor.");
  if ([bhk, carpet, price].includes(undefined)) return fail(res, 400, "Check BHK, area and price.");
  const count = (toFloor - fromFloor + 1) * perFloor;
  if (count > 2000) return fail(res, 400, "Add at most 2000 units at a time.");
  const ins = db.prepare(
    "INSERT OR IGNORE INTO project_units (id, project_id, tower, floor_no, unit_no, bhk, carpet_area, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  let added = 0;
  db.transaction(() => {
    for (let f = fromFloor; f <= toFloor; f++) {
      for (let u = 1; u <= perFloor; u++) {
        const unitNo = `${tower ? `${tower}-` : ""}${f}${String(u).padStart(2, "0")}`;
        added += ins.run(nanoid(), req.project.id, tower, f, unitNo, bhk, carpet, price).changes;
      }
    }
  })();
  res.status(201).json({ data: { added, skipped: count - added } });
});

router.patch("/units/:unitId", (req, res) => {
  const u = db.prepare("SELECT * FROM project_units WHERE id = ?").get(req.params.unitId);
  const p = u && db.prepare("SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL").get(u.project_id);
  const role = p && orgRole(req.account.id, p.organization_id);
  if (!role) return notFound(res, "Unit");
  if (!ORG_MANAGER_ROLES.includes(role)) return fail(res, 403, "Your company role does not allow this.");
  const b = req.body || {};
  const status = b.status === undefined ? u.status : oneOf(b.status, ["available", "hold", "sold"], null);
  if (!status) return fail(res, 400, "Use a booking to mark a unit booked.");
  if (u.status === "booked" && status !== "sold") return fail(res, 409, "Cancel the booking first.");
  const price = b.price === undefined ? u.price : num(b.price);
  if (price === undefined) return fail(res, 400, "Enter a valid price.");
  db.prepare("UPDATE project_units SET status = ?, price = ?, updated_at = datetime('now') WHERE id = ?").run(status, price, u.id);
  res.json({ success: true });
});

router.delete("/units/:unitId", (req, res) => {
  const u = db.prepare("SELECT * FROM project_units WHERE id = ?").get(req.params.unitId);
  const p = u && db.prepare("SELECT * FROM projects WHERE id = ?").get(u.project_id);
  const role = p && orgRole(req.account.id, p.organization_id);
  if (!role) return notFound(res, "Unit");
  if (!ORG_MANAGER_ROLES.includes(role)) return fail(res, 403, "Your company role does not allow this.");
  if (u.status !== "available") return fail(res, 409, "Only available units can be removed.");
  db.prepare("DELETE FROM project_units WHERE id = ?").run(u.id);
  res.json({ success: true });
});

// ---------------------------------------------------------------- bookings and commissions

router.get("/projects/:projectId/bookings", loadProject(), (req, res) => {
  const rows = db
    .prepare(
      `SELECT b.*, u.unit_no, u.tower FROM bookings b LEFT JOIN project_units u ON u.id = b.unit_id WHERE b.project_id = ? ORDER BY b.created_at DESC`
    )
    .all(req.project.id);
  res.json({ data: rows });
});

router.post("/projects/:projectId/bookings", loadProject(ORG_MANAGER_ROLES), (req, res) => {
  const b = req.body || {};
  const unit = db.prepare("SELECT * FROM project_units WHERE id = ? AND project_id = ?").get(String(b.unitId || ""), req.project.id);
  if (!unit) return fail(res, 400, "Choose a unit.", { fields: { unitId: "Required." } });
  if (!["available", "hold"].includes(unit.status)) return fail(res, 409, "This unit is not available.");
  let lead = null;
  if (b.leadId) {
    lead = db.prepare("SELECT * FROM leads WHERE id = ? AND organization_id = ? AND deleted_at IS NULL").get(String(b.leadId), req.project.organization_id);
    if (!lead) return fail(res, 400, "Choose a lead of this company.");
  }
  const buyerName = str(b.buyerName || lead?.name, 80);
  const buyerPhone = b.buyerPhone ? normalizePhone(b.buyerPhone) : lead?.phone || "";
  const amount = num(b.amount);
  if (buyerName.length < 2) return fail(res, 400, "Enter the buyer's name.", { fields: { buyerName: "Required." } });
  if (b.buyerPhone && !buyerPhone) return fail(res, 400, "Enter a valid mobile number.", { fields: { buyerPhone: "Invalid." } });
  if (!amount) return fail(res, 400, "Enter the booking amount (deal value).", { fields: { amount: "Required." } });

  const id = nanoid();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO bookings (id, project_id, unit_id, lead_id, buyer_name, buyer_phone, amount, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.project.id, unit.id, lead?.id || null, buyerName, buyerPhone, amount, req.account.id);
    db.prepare("UPDATE project_units SET status = 'booked', updated_at = datetime('now') WHERE id = ?").run(unit.id);
    if (lead) {
      db.prepare("UPDATE leads SET stage = 'won', status = 'Closed' WHERE id = ?").run(lead.id);
      addActivity(lead.id, req.account.id, "deal", `Booked unit ${unit.unit_no}`, { bookingId: id, amount });
    }
  })();
  audit(req, "booking.created", { entity: "booking", entityId: id, meta: { project: req.project.id, unit: unit.id } });
  res.status(201).json({ data: { id } });
});

router.post("/bookings/:bookingId/cancel", (req, res) => {
  const bk = db.prepare("SELECT * FROM bookings WHERE id = ?").get(req.params.bookingId);
  const p = bk && db.prepare("SELECT * FROM projects WHERE id = ?").get(bk.project_id);
  const role = p && orgRole(req.account.id, p.organization_id);
  if (!role) return notFound(res, "Booking");
  if (!ORG_ADMIN_ROLES.includes(role)) return fail(res, 403, "Only company owners and admins can cancel bookings.");
  if (bk.status === "cancelled") return fail(res, 409, "Already cancelled.");
  db.transaction(() => {
    db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(bk.id);
    if (bk.unit_id) db.prepare("UPDATE project_units SET status = 'available', updated_at = datetime('now') WHERE id = ?").run(bk.unit_id);
  })();
  audit(req, "booking.cancelled", { entity: "booking", entityId: bk.id });
  res.json({ success: true });
});

export default router;
