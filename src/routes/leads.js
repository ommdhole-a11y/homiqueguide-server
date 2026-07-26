import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapLead } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";

const router = Router();

const INTERESTS = ["buying", "selling", "renting", "investing"];
const STATUSES = ["New", "Contacted", "Qualified", "Closed", "Lost"];

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM leads WHERE region = ? ORDER BY date DESC, created_at DESC").all(region)
    : db.prepare("SELECT * FROM leads ORDER BY date DESC, created_at DESC").all();
  res.json({ data: rows.map(mapLead) });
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

  const row = db.prepare("SELECT * FROM leads WHERE id = ?").get(req.params.id);
  res.json({ data: mapLead(row) });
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
