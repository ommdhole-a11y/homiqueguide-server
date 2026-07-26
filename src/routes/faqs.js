import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../db.js";
import { mapFaq } from "../mappers.js";
import { requireAuth, normalizeRegion } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, (req, res) => {
  const region = normalizeRegion(req.query.region);
  const rows = region
    ? db.prepare("SELECT * FROM faqs WHERE region = ? ORDER BY updated_at DESC").all(region)
    : db.prepare("SELECT * FROM faqs ORDER BY updated_at DESC").all();
  res.json({ data: rows.map(mapFaq) });
});

router.post("/", requireAuth, (req, res) => {
  const body = req.body || {};
  const region = normalizeRegion(body.region);
  if (!body.question || !body.answer || !region) {
    return res.status(400).json({ error: "Question, answer, and region are required." });
  }

  const id = nanoid();
  db.prepare(`
    INSERT INTO faqs (id, question, answer, category, region)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, body.question, body.answer, body.category || "General", region);

  const row = db.prepare("SELECT * FROM faqs WHERE id = ?").get(id);
  res.status(201).json({ data: mapFaq(row) });
});

router.put("/:id", requireAuth, (req, res) => {
  const existing = db.prepare("SELECT * FROM faqs WHERE id = ?").get(req.params.id);
  if (!existing) return res.status(404).json({ error: "FAQ not found." });

  const body = req.body || {};
  const region = normalizeRegion(body.region) || existing.region;

  db.prepare(`
    UPDATE faqs SET question = ?, answer = ?, category = ?, region = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    body.question ?? existing.question,
    body.answer ?? existing.answer,
    body.category ?? existing.category,
    region,
    req.params.id
  );

  const row = db.prepare("SELECT * FROM faqs WHERE id = ?").get(req.params.id);
  res.json({ data: mapFaq(row) });
});

router.delete("/:id", requireAuth, (req, res) => {
  const result = db.prepare("DELETE FROM faqs WHERE id = ?").run(req.params.id);
  if (!result.changes) return res.status(404).json({ error: "FAQ not found." });
  res.json({ success: true });
});

export default router;
