import { Router } from "express";
import db from "../db.js";
import { mapSettings } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM settings WHERE region = ?").all(region)
    : db.prepare("SELECT * FROM settings ORDER BY region").all();
  res.json({ data: rows.map(mapSettings) });
});

router.put("/:region", requireAuth, (req, res) => {
  const region = normalizeRegion(req.params.region);
  if (!region) return res.status(400).json({ error: "Invalid region." });

  const existing = db.prepare("SELECT * FROM settings WHERE region = ?").get(region);
  if (!existing) return res.status(404).json({ error: "Settings not found for region." });

  const body = req.body || {};
  db.prepare(`
    UPDATE settings SET
      site_name = ?, email = ?, phone = ?, address = ?,
      currency = ?, locale = ?, url = ?, updated_at = datetime('now')
    WHERE region = ?
  `).run(
    body.siteName ?? existing.site_name,
    body.email ?? existing.email,
    body.phone ?? existing.phone,
    body.address ?? existing.address,
    body.currency ?? existing.currency,
    body.locale ?? existing.locale,
    body.url ?? existing.url,
    region
  );

  const row = db.prepare("SELECT * FROM settings WHERE region = ?").get(region);
  res.json({ data: mapSettings(row) });
});

export default router;
