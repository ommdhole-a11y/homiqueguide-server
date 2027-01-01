import fs from "fs";
import path from "path";
import db, { uploadsDir } from "./db.js";
import { saveAsWebp, VARIANT_WIDTHS, variantKeys } from "./routes/uploads.js";
import { keyFromUrl, removeFiles } from "./lib/storage.js";
import { trashUrls } from "./lib/trash.js";

const LEGACY = /^\/uploads\/([A-Za-z0-9_-]+)\.(jpg|png|avif)$/;
const DAY = 24 * 60 * 60 * 1000;

// Runs at startup and then daily: banners uploaded before WebP conversion
// existed are converted (with their smaller copies), and files nothing uses
// any more are removed once they are a week old (a draft may still use them).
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
          converted.set(url, (await saveAsWebp(fs.readFileSync(file), { scope: "banners", id: m[1] })).url);
          fs.rmSync(file, { force: true }); // the WebP copy replaces it
        }
        db.prepare(`UPDATE banners SET ${col} = ? WHERE id = ?`).run(converted.get(url), row.id);
      } catch (e) {
        console.error(`Could not convert ${url}:`, e.message);
      }
    }
  }

  const used = new Set();
  // Every column that can point at an upload. A file is kept if any row uses it.
  const SOURCES = [
    "SELECT image_url AS u FROM banners",
    "SELECT mobile_image_url AS u FROM banners",
    "SELECT url AS u FROM property_media",
    "SELECT cover_url AS u FROM properties",
    "SELECT logo_url AS u FROM organizations",
    "SELECT cover_url AS u FROM projects",
    "SELECT document_url AS u FROM verification_requests",
    "SELECT avatar_url AS u FROM user_profiles",
    "SELECT logo_url AS u FROM builders",
    "SELECT cover_url AS u FROM builders",
    "SELECT cover_url AS u FROM blog_posts",
    "SELECT cover_url AS u FROM news_posts",
  ];
  const urls = [];
  for (const sql of SOURCES) {
    try {
      for (const r of db.prepare(sql).all()) urls.push(r.u);
    } catch {
      // table not created yet
    }
  }
  try {
    urls.push(...trashUrls());
  } catch {
    // table not created yet
  }
  // Pictures placed inside article text count as used too.
  for (const table of ["blog_posts", "news_posts"]) {
    try {
      for (const r of db.prepare(`SELECT content FROM ${table}`).all()) {
        for (const m of String(r.content || "").matchAll(/(?:\/uploads\/|https:\/\/[^\s"')]+\/)(?:properties|banners|blog)\/[^\s"')]+?\.webp/g)) urls.push(m[0]);
      }
    } catch {
      // table not created yet
    }
  }
  {
    for (const url of urls) {
      const m = /^\/uploads\/([A-Za-z0-9_-]+)\.(\w+)$/.exec(url || "");
      if (!m) continue;
      used.add(`${m[1]}.${m[2]}`);
      for (const w of VARIANT_WIDTHS) used.add(`${m[1]}-${w}.webp`);
    }
  }
  let removed = 0;
  // Stored images (local folders or R2), tracked in media_files.
  const usedKeys = new Set(urls.map(keyFromUrl).filter(Boolean));
  const stale = db
    .prepare("SELECT key FROM media_files WHERE created_at < datetime('now', '-7 days')")
    .all()
    .filter((r) => !usedKeys.has(r.key));
  for (const { key } of stale) {
    try {
      await removeFiles(variantKeys(key));
      db.prepare("DELETE FROM media_files WHERE key = ?").run(key);
      removed += 1;
    } catch (e) {
      console.error(`Could not remove ${key}:`, e.message);
    }
  }
  // Older flat files directly in data/uploads (PDFs, avatars, logos, legacy photos).
  for (const name of fs.readdirSync(uploadsDir)) {
    const full = path.join(uploadsDir, name);
    if (!fs.statSync(full).isFile()) continue;
    // Keep a week of grace: a listing draft may be saved days after upload.
    if (used.has(name) || Date.now() - fs.statSync(full).mtimeMs < 7 * DAY) continue;
    fs.rmSync(full, { force: true });
    removed += 1;
  }
  if (converted.size || removed) {
    console.log(`Uploads: converted ${converted.size} image(s) to WebP, removed ${removed} unused file(s).`);
  }
}
