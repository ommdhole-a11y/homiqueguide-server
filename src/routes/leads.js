import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapLead } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";
import { STAGE_LABEL } from "../lib/leads.js";

// Admin lead list with the listing it came from (photo, price, place, lister)
// and where the lister has got to with it (stage, next follow-up).
const ADMIN_SELECT = `SELECT l.*, p.title AS p_title, p.slug AS p_slug, p.purpose AS p_purpose, p.price AS p_price,
    p.city AS p_city, p.locality AS p_locality, p.region AS p_region, p.status AS p_status,
    COALESCE(NULLIF(p.cover_url, ''), (SELECT m.url FROM property_media m WHERE m.property_id = p.id AND m.kind = 'image'
      ORDER BY m.sort_order, m.created_at LIMIT 1), '') AS p_cover,
    COALESCE(o.name, ou.name, '') AS lister_name, au.name AS assigned_name, pr.name AS project_name,
    (SELECT MIN(f.due_at) FROM follow_ups f WHERE f.lead_id = l.id AND f.done_at IS NULL) AS next_due,
    (SELECT COUNT(*) FROM follow_ups f WHERE f.lead_id = l.id AND f.done_at IS NULL) AS open_followups,
    (SELECT COUNT(*) FROM lead_activities a WHERE a.lead_id = l.id) AS activity_count
  FROM leads l
  LEFT JOIN properties p ON p.id = l.property_id
  LEFT JOIN projects pr ON pr.id = l.project_id
  LEFT JOIN organizations o ON o.id = COALESCE(p.organization_id, l.organization_id)
  LEFT JOIN users ou ON ou.id = COALESCE(p.owner_user_id, l.owner_user_id)
  LEFT JOIN users au ON au.id = l.assigned_to`;

function mapAdminLead(r) {
  return {
    ...mapLead(r),
    stage: r.stage || "new",
    stageLabel: STAGE_LABEL[r.stage] || "New",
    budget: r.budget || "",
    assignedName: r.assigned_name || "",
    listerName: r.lister_name || "",
    nextFollowUpAt: r.next_due || null,
    openFollowUps: r.open_followups || 0,
    activityCount: r.activity_count || 0,
    updatedAt: r.updated_at || r.created_at,
    property: r.property_id && r.p_title
      ? {
          id: r.property_id,
          title: r.p_title,
          slug: r.p_slug,
          purpose: r.p_purpose,
          price: r.p_price,
          city: r.p_city,
          locality: r.p_locality,
          region: r.p_region,
          status: r.p_status,
          coverUrl: r.p_cover || "",
        }
      : null,
    projectName: r.project_name || "",
  };
}

const router = Router();

const INTERESTS = ["buying", "selling", "renting", "investing"];
const STATUSES = ["New", "Contacted", "Qualified", "Closed", "Lost"];

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const where = region ? "WHERE l.deleted_at IS NULL AND l.region = ?" : "WHERE l.deleted_at IS NULL";
  const rows = db.prepare(`${ADMIN_SELECT} ${where} ORDER BY l.created_at DESC`).all(...(region ? [region] : []));
  res.json({ data: rows.map(mapAdminLead) });
});

// One lead with its timeline and follow-ups (read view for admins).
router.get("/:id", requireAuth, (req, res) => {
  const row = db.prepare(`${ADMIN_SELECT} WHERE l.id = ?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: "Lead not found." });
  const activities = db
    .prepare(
      `SELECT a.id, a.kind, a.body, a.created_at AS createdAt, u.name AS actor FROM lead_activities a
       LEFT JOIN users u ON u.id = a.actor_id WHERE a.lead_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 100`
    )
    .all(row.id);
  const followUps = db
    .prepare("SELECT id, due_at AS dueAt, note, done_at AS doneAt FROM follow_ups WHERE lead_id = ? ORDER BY done_at IS NOT NULL, due_at")
    .all(row.id);
  const visits = db
    .prepare("SELECT id, scheduled_at AS scheduledAt, status, notes FROM site_visits WHERE lead_id = ? ORDER BY scheduled_at DESC")
    .all(row.id);
  res.json({ data: { ...mapAdminLead(row), activities, followUps, visits } });
});

router.patch("/:id", requireAuth, (req, res) => {
  const existing = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "Lead not found." });

  const { status, interest } = req.body || {};
  const nextStatus = status && STATUSES.includes(status) ? status : existing.status;
  const nextInterest = interest && INTERESTS.includes(interest) ? interest : existing.interest;

  db.prepare("UPDATE leads SET status = ?, interest = ? WHERE id = ?").run(
    nextStatus,
    nextInterest,
    req.params.id
  );

  const row = db.prepare(`${ADMIN_SELECT} WHERE l.id = ?`).get(req.params.id);
  res.json({ data: mapAdminLead(row) });
});

router.delete("/:id", requireAuth, (req, res) => {
  const result = db.prepare("DELETE FROM leads WHERE id = ?").run(req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Lead not found." });
  res.json({ success: true });
});

export function createLead({ name, email, phone, interest, region, message, source }) {
  const normalizedRegion = normalizeRegion(region);
  if (!name || !email || !normalizedRegion) {
    return { error: "Name, email, and region are required.", status: 400 };
  }

  const mappedInterest = INTERESTS.includes(String(interest || "").toLowerCase())
    ? String(interest).toLowerCase()
    : "buying";

  const id = nanoid();
  db.prepare(`
    INSERT INTO leads (id, name, email, phone, interest, region, status, message, source, date)
    VALUES (?, ?, ?, ?, ?, ?, 'New', ?, ?, date('now'))
  `).run(
    id,
    name,
    email,
    phone || "",
    mappedInterest,
    normalizedRegion,
    message || "",
    source || "contact"
  );

  const row = db.prepare("SELECT * FROM leads WHERE id = ?").get(id);
  return { data: mapLead(row) };
}

export default router;
