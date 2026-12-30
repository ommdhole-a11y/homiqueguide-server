// Phase 6: numbers for the role dashboards, computed from real rows only.
import { ownBuilderPage } from "../../lib/builders.js";
import { Router } from "express";
import db from "../../db.js";
import { PROPERTY_SCOPE, LEAD_SCOPE, memberships } from "../../lib/access.js";
import { STAGES, STAGE_LABEL } from "../../lib/leads.js";

const router = Router();

function dayKeys(days) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) out.push(new Date(Date.now() - i * 864e5).toISOString().slice(0, 10));
  return out;
}

router.get("/analytics/overview", (req, res) => {
  const me = req.account.id;
  const p = { me };
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 7), 365);
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

  const listings = db
    .prepare(
      `SELECT COUNT(*) total,
         SUM(CASE WHEN p.moderation_status='approved' AND p.status='Active' AND p.paused=0 THEN 1 ELSE 0 END) live,
         SUM(CASE WHEN p.moderation_status='pending' THEN 1 ELSE 0 END) in_review,
         SUM(CASE WHEN p.moderation_status IN ('draft','changes_requested') THEN 1 ELSE 0 END) drafts,
         SUM(CASE WHEN p.moderation_status='rejected' THEN 1 ELSE 0 END) rejected,
         IFNULL(SUM(p.views),0) views
       FROM properties p WHERE ${PROPERTY_SCOPE}`
    )
    .get(p);
  const viewsInRange = db
    .prepare(`SELECT v.day, COUNT(*) n FROM property_views v JOIN properties p ON p.id = v.property_id WHERE ${PROPERTY_SCOPE} AND v.day >= @since GROUP BY v.day`)
    .all({ ...p, since });

  const leadTotals = db
    .prepare(
      `SELECT COUNT(*) total,
         SUM(CASE WHEN l.created_at >= @week THEN 1 ELSE 0 END) this_week,
         SUM(CASE WHEN l.stage='won' THEN 1 ELSE 0 END) won,
         SUM(CASE WHEN l.stage='lost' THEN 1 ELSE 0 END) lost,
         SUM(CASE WHEN l.assigned_to IS NULL THEN 1 ELSE 0 END) unassigned
       FROM leads l WHERE ${LEAD_SCOPE}`
    )
    .get({ ...p, week: new Date(Date.now() - 7 * 864e5).toISOString().replace("T", " ").slice(0, 19) });
  const byStage = db.prepare(`SELECT l.stage, COUNT(*) n FROM leads l WHERE ${LEAD_SCOPE} GROUP BY l.stage`).all(p);
  const bySource = db.prepare(`SELECT l.source, COUNT(*) n FROM leads l WHERE ${LEAD_SCOPE} GROUP BY l.source ORDER BY n DESC`).all(p);
  const leadsPerDay = db
    .prepare(`SELECT substr(l.created_at,1,10) day, COUNT(*) n FROM leads l WHERE ${LEAD_SCOPE} AND l.created_at >= @since GROUP BY day`)
    .all({ ...p, since });
  const topListings = db
    .prepare(
      `SELECT p.id, p.title, p.views, (SELECT COUNT(*) FROM leads l WHERE l.property_id = p.id AND l.deleted_at IS NULL) leads
       FROM properties p WHERE ${PROPERTY_SCOPE} ORDER BY leads DESC, p.views DESC LIMIT 5`
    )
    .all(p);

  const now = new Date().toISOString();
  const visitsUpcoming = db
    .prepare(`SELECT COUNT(*) n FROM site_visits v JOIN leads l ON l.id = v.lead_id WHERE ${LEAD_SCOPE} AND v.status='scheduled' AND v.scheduled_at >= @now`)
    .get({ ...p, now }).n;
  const followUpsOverdue = db
    .prepare(`SELECT COUNT(*) n FROM follow_ups f JOIN leads l ON l.id = f.lead_id WHERE ${LEAD_SCOPE} AND f.done_at IS NULL AND f.due_at < @now AND (f.assigned_to = @me OR f.assigned_to IS NULL)`)
    .get({ ...p, now }).n;

  const buyer = {
    saved: db.prepare("SELECT COUNT(*) n FROM saved_properties WHERE user_id = ?").get(me).n,
    enquiries: db.prepare("SELECT COUNT(*) n FROM leads WHERE buyer_user_id = ? AND deleted_at IS NULL").get(me).n,
    visits: db
      .prepare("SELECT COUNT(*) n FROM site_visits v JOIN leads l ON l.id = v.lead_id WHERE l.buyer_user_id = ? AND v.status='scheduled' AND v.scheduled_at >= ?")
      .get(me, now).n,
  };

  const devOrgs = memberships(me).filter((m) => m.type === "developer").map((m) => m.id);
  let developer = null;
  if (devOrgs.length) {
    const ph = devOrgs.map(() => "?").join(",");
    developer = {
      projects: db.prepare(`SELECT COUNT(*) n FROM projects WHERE organization_id IN (${ph}) AND deleted_at IS NULL`).get(...devOrgs).n,
      units: db
        .prepare(
          `SELECT u.status, COUNT(*) n FROM project_units u JOIN projects p ON p.id = u.project_id
           WHERE p.organization_id IN (${ph}) AND p.deleted_at IS NULL GROUP BY u.status`
        )
        .all(...devOrgs),
      bookings: db
        .prepare(`SELECT COUNT(*) n, IFNULL(SUM(b.amount),0) value FROM bookings b JOIN projects p ON p.id = b.project_id WHERE p.organization_id IN (${ph}) AND b.status='booked'`)
        .get(...devOrgs),
    };
  }

  const partner = {
    leads: db.prepare("SELECT COUNT(*) n FROM leads WHERE partner_user_id = ? AND deleted_at IS NULL").get(me).n,
    bookings: db.prepare("SELECT COUNT(*) n FROM bookings WHERE partner_user_id = ? AND status='booked'").get(me).n,
    commissions: db.prepare("SELECT status, IFNULL(SUM(amount),0) amount FROM commissions WHERE partner_user_id = ? GROUP BY status").all(me),
  };

  const keys = dayKeys(days);
  const viewMap = Object.fromEntries(viewsInRange.map((r) => [r.day, r.n]));
  const leadMap = Object.fromEntries(leadsPerDay.map((r) => [r.day, r.n]));
  const total = leadTotals.total || 0;
  res.json({
    data: {
      days,
      listings: { ...listings, views: listings.views || 0 },
      leads: {
        ...leadTotals,
        conversion: total ? Math.round(((leadTotals.won || 0) / total) * 1000) / 10 : 0,
        byStage: STAGES.map((s) => ({ stage: s, label: STAGE_LABEL[s], n: byStage.find((r) => r.stage === s)?.n || 0 })),
        bySource,
      },
      series: keys.map((d) => ({ day: d, views: viewMap[d] || 0, leads: leadMap[d] || 0 })),
      topListings,
      visitsUpcoming,
      followUpsOverdue,
      buyer,
      developer,
      builderPage: ownBuilderPage(me),
      partner,
    },
  });
});

export default router;
