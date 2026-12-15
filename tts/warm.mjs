// Pre-makes the assistant's fixed lines so calls play them instantly.
// Usage on the server: node warm.mjs <api data dir>   (e.g. /home/hq-api/app/data)
// The file names match src/routes/app/voice.js (sha1 of "v1|lang|text").
import fs from "fs";
import path from "path";
import crypto from "crypto";

const dir = path.join(process.argv[2] || "../data", "tts-cache");
const url = (process.env.TTS_URL || "http://127.0.0.1:4110") + "/tts";
fs.mkdirSync(dir, { recursive: true });
const lines = JSON.parse(fs.readFileSync(new URL("./warm-lines.json", import.meta.url)));
let made = 0, had = 0, failed = 0;
for (const { lang, text } of lines) {
  const file = path.join(dir, crypto.createHash("sha1").update(`v1|${lang}|${text}`).digest("hex") + ".mp3");
  if (fs.existsSync(file)) { had++; continue; }
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, lang }) }).catch(() => null);
  if (!r?.ok) { failed++; continue; }
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  made++;
}
console.log(`made ${made}, already ${had}, failed ${failed}, total ${lines.length}`);
