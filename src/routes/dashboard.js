import { Router } from "express";
import db from "../db.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";

const router = Router();

router.get("/stats", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);

  const count = (table, whereRegion = true) => {
    if (region && whereRegion) {
      return db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE region = ?`).get(region).c;
    }
    return db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
  };

  const activeProperties = region
    ? db
        .prepare("SELECT COUNT(*) AS c FROM properties WHERE region = ? AND status = 'Active'")
        .get(region).c
    : db.prepare("SELECT COUNT(*) AS c FROM properties WHERE status = 'Active'").get().c;

  const newLeads = region
    ? db
        .prepare("SELECT COUNT(*) AS c FROM leads WHERE region = ? AND status = 'New'")
        .get(region).c
    : db.prepare("SELECT COUNT(*) AS c FROM leads WHERE status = 'New'").get().c;

  const recentLeads = region
    ? db
        .prepare(
          "SELECT id, name, email, phone, interest, region, status, date FROM leads WHERE region = ? ORDER BY date DESC, created_at DESC LIMIT 5"
        )
        .all(region)
    : db
        .prepare(
          "SELECT id, name, email, phone, interest, region, status, date FROM leads ORDER BY date DESC, created_at DESC LIMIT 5"
        )
        .all();

  const regionBreakdown = ["India", "UK", "US"].map((r) => ({
    region: r,
    properties: db.prepare("SELECT COUNT(*) AS c FROM properties WHERE region = ?").get(r).c,
    leads: db.prepare("SELECT COUNT(*) AS c FROM leads WHERE region = ?").get(r).c,
  }));

  res.json({
    data: {
      properties: count("properties"),
      leads: count("leads"),
      faqs: count("faqs"),
      seoPages: count("seo_pages"),
      activeProperties,
      newLeads,
      // Names and numbers of people: only with access to Leads.
      recentLeads: req.user.access && !req.user.access.leads ? [] : recentLeads,
      regionBreakdown,
    },
  });
});

export default router;
