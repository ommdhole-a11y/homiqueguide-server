import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapLead } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";
import { STAGE_LABEL, addActivity } from "../lib/leads.js";
import { notify } from "../lib/notify.js";
import { moveToTrash } from "../lib/trash.js";
import { page, text } from "./app/helpers.js";
import { cleanString, normalizeEmail, normalizePhone } from "../lib/validate.js";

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

// Every lead belongs to exactly one group, shown as a tab in the admin panel.
const OF_PROPERTY = ["property_enquiry", "site_visit_request", "visit_booking", "whatsapp_click", "call_click"];
export function leadGroup(l) {
  if (["whatsapp_bot", "whatsapp"].includes(l.source)) return "whatsapp";
  if (l.source === "dealers") return "dealers";
  if (l.source === "builder_page") return "property";
  if (String(l.source).startsWith("packages_")) return "packages";
  if (l.property_id || l.project_id || OF_PROPERTY.includes(l.source)) return "property";
  if (!l.source || l.source === "contact") return "contact";
  return "other";
}

// The same rule in SQL, so the list can be filtered and counted a page at a time.
const GROUP_SQL = `CASE
    WHEN l.source IN ('whatsapp_bot', 'whatsapp') THEN 'whatsapp'
    WHEN l.source = 'dealers' THEN 'dealers'
    WHEN l.source = 'builder_page' THEN 'property'
    WHEN substr(l.source, 1, 9) = 'packages_' THEN 'packages'
    WHEN l.property_id IS NOT NULL AND l.property_id <> '' OR l.project_id IS NOT NULL AND l.project_id <> '' OR l.source IN (${OF_PROPERTY.map((s) => `'${s}'`).join(", ")}) THEN 'property'
    WHEN COALESCE(l.source, '') IN ('', 'contact') THEN 'contact'
    ELSE 'other' END`;

function mapAdminLead(r) {
  return {
    ...mapLead(r),
    stage: r.stage || "new",
    stageLabel: STAGE_LABEL[r.stage] || "New",
    budget: r.budget || "",
    group: leadGroup(r),
    assignedTo: r.assigned_to || "",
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

// ?page=1&limit=50 with filters gives one page, the tab counts and the totals
// above the list. Without ?page every lead comes at once (older panel).
function leadPage(req, res) {
  const q = req.query;
  const { limit, offset, page: p } = page(req, 1000);
  const base = ["l.deleted_at IS NULL"];
  const params = {};
  const add = (list, sql, key, value) => { list.push(sql); params[key] = value; };
  const region = normalizeRegion(q.region);
  if (region) add(base, "l.region = @region", "region", region);
  const inGroup = [...base];
  const group = String(q.group || "all");
  if (group !== "all") add(inGroup, `${GROUP_SQL} = @group`, "group", group);
  const where = [...inGroup];
  if (STATUSES.includes(q.status)) add(where, "l.status = @status", "status", q.status);
  if (INTERESTS.includes(q.interest)) add(where, "l.interest = @interest", "interest", q.interest);
  if (q.assigned === "none") where.push("COALESCE(l.assigned_to, '') = ''");
  else if (q.assigned) add(where, "l.assigned_to = @assigned", "assigned", String(q.assigned));
  for (const [key, sign] of [["from", ">="], ["to", "<="]]) {
    const t = Date.parse(q[key] || "");
    if (Number.isFinite(t)) add(where, `l.created_at ${sign} @${key}`, key, new Date(t).toISOString().slice(0, 19).replace("T", " "));
  }
  const text = String(q.q || "").trim().slice(0, 80).replace(/[\\%_]/g, "\\$&");
  if (text) add(where, "(l.name LIKE @q ESCAPE '\\' OR l.email LIKE @q ESCAPE '\\' OR l.phone LIKE @q ESCAPE '\\' OR p.title LIKE @q ESCAPE '\\')", "q", `%${text}%`);

  // better-sqlite3 refuses parameters a query does not use.
  const only = (sql) => Object.fromEntries(Object.entries(params).filter(([k]) => new RegExp(`@${k}\\b`).test(sql)));
  const one = (sql) => db.prepare(sql).get(only(sql));
  const all = (sql, extra = {}) => db.prepare(sql).all({ ...only(sql), ...extra });
  const counts = { all: 0 };
  for (const r of all(`SELECT ${GROUP_SQL} AS g, COUNT(*) n FROM leads l WHERE ${base.join(" AND ")} GROUP BY g`)) { counts[r.g] = r.n; counts.all += r.n; }
  const stats = one(`SELECT COUNT(*) AS total, COALESCE(SUM(l.status = 'New'), 0) AS fresh, COALESCE(SUM(COALESCE(l.assigned_to, '') = ''), 0) AS unassigned,
      COALESCE(SUM(datetime((SELECT MIN(f.due_at) FROM follow_ups f WHERE f.lead_id = l.id AND f.done_at IS NULL)) < datetime('now')), 0) AS overdue
    FROM leads l WHERE ${inGroup.join(" AND ")}`);
  const total = one(`SELECT COUNT(*) n FROM leads l LEFT JOIN properties p ON p.id = l.property_id WHERE ${where.join(" AND ")}`).n;
  const rows = all(`${ADMIN_SELECT} WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC, l.id LIMIT @limit OFFSET @offset`, { limit, offset });
  const assignees = all(`SELECT DISTINCT u.id, u.name FROM leads l JOIN users u ON u.id = l.assigned_to WHERE ${base.join(" AND ")} ORDER BY u.name COLLATE NOCASE LIMIT 200`);
  res.json({ data: rows.map(mapAdminLead), total, page: p, limit, counts, stats, assignees });
}

router.get("/", requireAuth, (req, res) => {
  if (req.query.page) return leadPage(req, res);
  const region = normalizeRegion(req.query.region);
  const where = region ? "WHERE l.deleted_at IS NULL AND l.region = ?" : "WHERE l.deleted_at IS NULL";
  const rows = db.prepare(`${ADMIN_SELECT} ${where} ORDER BY l.created_at DESC`).all(...(region ? [region] : []));
  res.json({ data: rows.map(mapAdminLead) });
});

// People a lead can be given to: any active account, staff first.
router.get("/assignees", requireAuth, (req, res) => {
  const q = `%${String(req.query.q || "").trim().slice(0, 60).replace(/[%_]/g, "")}%`;
  const rows = db.prepare(`SELECT u.id, u.name, u.email, u.phone, u.role, u.active_role AS activeRole FROM users u
    WHERE u.status = 'active' AND u.role <> 'staff' AND u.deleted_at IS NULL AND (u.name LIKE @q OR u.email LIKE @q OR u.phone LIKE @q)
    ORDER BY u.role IN ('admin', 'super_admin') DESC, u.name COLLATE NOCASE LIMIT 30`).all({ q });
  res.json({ data: rows.map(({ role, ...u }) => ({ ...u, staff: ["admin", "super_admin"].includes(role) })) });
});

// Give one or many leads to a person ("" takes them back). They see the lead
// in their own dashboard and get a notification.
router.post("/assign", requireAuth, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))].slice(0, 500) : [];
  if (!ids.length) return res.status(400).json({ error: "Choose at least one lead." });
  const to = req.body?.userId ? db.prepare("SELECT id, name FROM users WHERE id = ? AND status = 'active' AND deleted_at IS NULL").get(String(req.body.userId)) : null;
  if (req.body?.userId && !to) return res.status(400).json({ error: "This person's account is not active." });
  const done = [];
  db.transaction(() => {
    for (const id of ids) {
      const l = db.prepare("SELECT id, name, assigned_to FROM leads WHERE id = ? AND deleted_at IS NULL").get(id);
      if (!l || (l.assigned_to || "") === (to?.id || "")) continue;
      db.prepare("UPDATE leads SET assigned_to = ? WHERE id = ?").run(to?.id || null, id);
      db.prepare("UPDATE follow_ups SET assigned_to = ? WHERE lead_id = ? AND done_at IS NULL").run(to?.id || null, id);
      db.prepare("UPDATE site_visits SET assigned_to = ? WHERE lead_id = ? AND status = 'scheduled'").run(to?.id || null, id);
      addActivity(id, req.user.id, "assign", to ? `Assigned to ${to.name}` : "Unassigned", { to: to?.id || null });
      done.push(l);
    }
  })();
  if (to && done.length && to.id !== req.user.id) {
    if (done.length === 1) notify(to.id, "lead_assigned", `Lead assigned: ${done[0].name}`, "", `/leads/${done[0].id}`);
    else notify(to.id, "lead_assigned", `${done.length} leads assigned to you`, "", "/leads");
  }
  const rows = ids.map((id) => db.prepare(`${ADMIN_SELECT} WHERE l.id = ?`).get(id)).filter(Boolean);
  res.json({ data: rows.map(mapAdminLead), changed: done.length });
});

// One lead with its timeline and follow-ups (read view for admins).
router.get("/:id", requireAuth, (req, res) => {
  const row = db.prepare(`${ADMIN_SELECT} WHERE l.id = ? AND l.deleted_at IS NULL`).get(req.params.id);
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
  const existing = db.prepare("SELECT * FROM leads WHERE id = ? AND deleted_at IS NULL").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "Lead not found." });

  const { status, interest } = req.body || {};
  const nextStatus = status && STATUSES.includes(status) ? status : existing.status;
  const nextInterest = interest && INTERESTS.includes(interest) ? interest : existing.interest;

  db.prepare("UPDATE leads SET status = ?, interest = ?, updated_at = datetime('now') WHERE id = ?").run(
    nextStatus,
    nextInterest,
    req.params.id
  );

  const row = db.prepare(`${ADMIN_SELECT} WHERE l.id = ?`).get(req.params.id);
  res.json({ data: mapAdminLead(row) });
});

router.delete("/:id", requireAuth, (req, res) => {
  if (!moveToTrash("leads", req.params.id, req.user.id)) return res.status(404).json({ error: "Lead not found." });
  res.json({ success: true });
});

// Phones are kept as typed (UK and US numbers come without a country code),
// only in E.164 when that is certain.
function readPhone(value) {
  const typed = cleanString(typeof value === "string" ? value : "", 30);
  if (!typed) return "";
  const digits = typed.replace(/\D/g, "").length;
  if (!/^[+\d][\d\s().-]*$/.test(typed) || digits < 7 || digits > 15) return null;
  return normalizePhone(typed) || typed;
}

export function createLead({ interest, region, source, ...typed }) {
  const normalizedRegion = normalizeRegion(region);
  const name = cleanString(typeof typed.name === "string" ? typed.name : "", 80);
  const email = typeof typed.email === "string" ? normalizeEmail(typed.email) : null;
  const phone = readPhone(typed.phone);
  const message = text(typeof typed.message === "string" ? typed.message : "", 4000);
  const fields = {};
  if (name.length < 2) fields.name = "Enter your name.";
  if (!email) fields.email = "Enter a valid email address.";
  if (phone === null) fields.phone = "Enter a valid phone number.";
  if (Object.keys(fields).length || !normalizedRegion) {
    return { error: Object.values(fields)[0] || "Region is required.", fields, status: 400 };
  }

  const mappedInterest = INTERESTS.includes(String(interest || "").toLowerCase())
    ? String(interest).toLowerCase()
    : "buying";

  // The same form sent twice (double tap, retry on a slow network) is one lead.
  const twin = db
    .prepare("SELECT * FROM leads WHERE email = ? AND name = ? AND phone = ? AND region = ? AND message = ? AND source = ? AND deleted_at IS NULL AND created_at >= datetime('now', '-10 minutes') LIMIT 1")
    .get(email, name, phone, normalizedRegion, message, source || "contact");
  if (twin) return { data: mapLead(twin) };

  const id = nanoid();
  db.prepare(`
    INSERT INTO leads (id, name, email, phone, interest, region, status, message, source, date)
    VALUES (?, ?, ?, ?, ?, ?, 'New', ?, ?, date('now'))
  `).run(
    id,
    name,
    email,
    phone,
    mappedInterest,
    normalizedRegion,
    message,
    source || "contact"
  );

  const row = db.prepare("SELECT * FROM leads WHERE id = ?").get(id);
  return { data: mapLead(row) };
}

export default router;
