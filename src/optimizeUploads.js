import fs from "fs";
import path from "path";
import db, { uploadsDir } from "./db.js";
import { saveAsWebp, VARIANT_WIDTHS } from "./routes/uploads.js";

const LEGACY = /^\/uploads\/([A-Za-z0-9_-]+)\.(jpg|png|avif)$/;
const DAY = 24 * 60 * 60 * 1000;

// Runs once at startup: banners uploaded before WebP conversion existed are
// converted (with their smaller copies), and files nothing uses any more are
// removed once they are a day old (younger ones may belong to an open form).
export async function optimizeUploads() {
  const columns = ["image_url", "mobile_image_url"];
  const rows = db.prepare("SELECT id, image_url, mobile_image_url FROM banners").all();
  const converted = new Map();

  for (const row of rows) {
    for (const col of columns) {
      const url = row[col];
      const m = LEGACY.exec(url || "");
      if (!m) continue;
      const file = path.join(uploadsDir, `${m[1]}.${m[2]}`);
      if (!converted.has(url) && !fs.existsSync(file)) continue;
      try {
        if (!converted.has(url)) {
          converted.set(url, (await saveAsWebp(fs.readFileSync(file), m[1])).url);
          fs.rmSync(file, { force: true }); // the WebP copy replaces it
        }
        db.prepare(`UPDATE banners SET ${col} = ? WHERE id = ?`).run(converted.get(url), row.id);
      } catch (e) {
        console.error(`Could not convert ${url}:`, e.message);
      }
    }
  }

  const used = new Set();
  for (const r of db.prepare("SELECT image_url, mobile_image_url FROM banners").all()) {
    for (const url of [r.image_url, r.mobile_image_url]) {
      const m = /^\/uploads\/([A-Za-z0-9_-]+)\.(\w+)$/.exec(url || "");
      if (!m) continue;
      used.add(`${m[1]}.${m[2]}`);
      for (const w of VARIANT_WIDTHS) used.add(`${m[1]}-${w}.webp`);
    }
  }
  let removed = 0;
  for (const name of fs.readdirSync(uploadsDir)) {
    const full = path.join(uploadsDir, name);
    if (used.has(name) || Date.now() - fs.statSync(full).mtimeMs < DAY) continue;
    fs.rmSync(full, { force: true });
    removed += 1;
  }
  if (converted.size || removed) {
    console.log(`Uploads: converted ${converted.size} image(s) to WebP, removed ${removed} unused file(s).`);
  }
}
