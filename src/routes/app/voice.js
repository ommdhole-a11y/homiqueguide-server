// Natural voice for the voice listing assistant. Signed-in users only; the
// audio comes from the local Kokoro service (tts/tts_server.py) and is cached
// on disk, so fixed questions are made once and then served instantly.
import { Router } from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { dataDir } from "../../db.js";
import { rateLimit } from "../../lib/security.js";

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

export default router;
