// Natural voice for the voice listing assistant. Signed-in users only; the
// audio comes from the local Kokoro service (tts/tts_server.py) and is cached
// on disk, so fixed questions are made once and then served instantly.
import { Router } from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { dataDir } from "../../db.js";
import { rateLimit } from "../../lib/security.js";
import db from "../../db.js";

const router = Router();
const TTS_URL = (process.env.TTS_URL || "http://127.0.0.1:4110").replace(/\/$/, "");
const cacheDir = path.join(dataDir, "tts-cache");
fs.mkdirSync(cacheDir, { recursive: true });

// A call is ~40 lines; this allows several calls an hour per person.
const perAccount = rateLimit({ name: "voice-tts", limit: 300, windowMs: 60 * 60_000, key: (req) => req.account.id });

router.post("/tts", perAccount, async (req, res) => {
  const text = String(req.body?.text || "").replace(/\s+/g, " ").trim().slice(0, 400);
  const lang = req.body?.lang === "en" ? "en" : "hi";
  if (!text) return res.status(400).json({ error: "Nothing to say." });

  const key = crypto.createHash("sha1").update(`v1|${lang}|${text}`).digest("hex");
  const file = path.join(cacheDir, `${key}.mp3`);
  const send = (buf) => {
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=604800" });
    res.send(buf);
  };
  if (fs.existsSync(file)) return send(fs.readFileSync(file));

  try {
    const r = await fetch(`${TTS_URL}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, lang }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`tts ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    fs.writeFile(file, buf, () => {});
    send(buf);
  } catch {
    // The page falls back to the browser's own voice.
    res.status(503).json({ error: "Voice is not available right now." });
  }
});

// What similar live listings ask, so the assistant can share real numbers.
// Only from approved, active listings; nothing is said with fewer than 3.
const MIN_SAMPLES = 3;
const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * p)))];

router.get("/price-insight", (req, res) => {
  const q = req.query;
  const purpose = q.purpose === "rent" ? "rent" : "sale";
  const category = ["residential", "commercial", "land"].includes(q.category) ? q.category : "residential";
  const city = String(q.city || "").trim().slice(0, 80);
  const locality = String(q.locality || "").trim().slice(0, 80);
  const bhk = Number(q.bhk) > 0 ? Math.round(Number(q.bhk)) : null;
  if (!city) return res.json({ data: null });

  const rows = (where, args) =>
    db.prepare(
      `SELECT price, carpet_area, super_area, plot_area, area_unit FROM properties
       WHERE moderation_status = 'approved' AND status = 'Active' AND paused = 0
         AND purpose = ? AND category = ? AND price > 0 AND city = ? COLLATE NOCASE ${where}`
    ).all(purpose, category, city, ...args);

  const tries = [];
  if (locality) tries.push(["locality", "AND locality = ? COLLATE NOCASE" + (bhk ? " AND bhk = ?" : ""), bhk ? [locality, bhk] : [locality]]);
  tries.push(["city", bhk ? "AND bhk = ?" : "", bhk ? [bhk] : []]);

  for (const [scope, where, args] of tries) {
    const list = rows(where, args);
    if (list.length < MIN_SAMPLES) continue;
    const prices = list.map((r) => r.price).sort((a, b) => a - b);
    // price per sq ft, from listings measured in sq ft
    const per = list
      .map((r) => {
        const a = category === "land" ? r.plot_area : r.carpet_area || r.super_area;
        return a > 0 && (r.area_unit || "sqft") === "sqft" ? r.price / a : null;
      })
      .filter(Boolean)
      .sort((a, b) => a - b);
    return res.json({
      data: {
        scope,
        place: scope === "locality" ? locality : city,
        count: list.length,
        low: pct(prices, 0.25),
        high: pct(prices, 0.75),
        median: pct(prices, 0.5),
        perSqft: per.length >= MIN_SAMPLES ? Math.round(pct(per, 0.5)) : null,
      },
    });
  }
  res.json({ data: null });
});

export default router;
