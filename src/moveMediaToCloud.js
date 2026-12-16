// Moves public images (listing photos, banners, blog and news covers) that
// are still stored on this server into the configured cloud storage
// (Cloudinary or R2, see lib/storage.js) and points the database at the new
// addresses.
//
//   node src/moveMediaToCloud.js            dry run: shows what would move
//   node src/moveMediaToCloud.js --apply    uploads and updates the database
//
// Local copies are left in place, so nothing breaks if something goes wrong;
// old /uploads links redirect to the cloud copy (see app.js). Private files
// (verification papers, listing PDFs, avatars, logos) are never touched.
import "dotenv/config";
import fs from "fs";
import path from "path";
import sharp from "sharp";
import db, { uploadsDir } from "./db.js";
import { storageDriver, putFile, urlFor } from "./lib/storage.js";
import { VARIANT_WIDTHS, variantKeys } from "./routes/uploads.js";

const apply = process.argv.includes("--apply");

// Columns holding a single public image URL, and the scope its files belong to.
const COLUMNS = [
  ["properties", "cover_url", "properties"],
  ["property_media", "url", "properties"],
  ["projects", "cover_url", "properties"],
  ["banners", "image_url", "banners"],
  ["banners", "mobile_image_url", "banners"],
  ["blog_posts", "cover_url", "blog"],
  ["news_posts", "cover_url", "blog"],
];
// Article text that may contain image links.
const TEXT_COLUMNS = [
  ["blog_posts", "content"],
  ["news_posts", "content"],
];

const SCOPED = /^\/uploads\/((properties|banners|blog)\/([a-z0-9-]+\/){1,3}[A-Za-z0-9_-]+\.webp)$/;
const FLAT = /^\/uploads\/([A-Za-z0-9_-]+)\.webp$/;

function tableExists(t) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
}

// Where an old /uploads URL goes in cloud storage, or null if it is not a public image.
function targetKey(url, scope) {
  const s = SCOPED.exec(url);
  if (s) return s[1];
  const f = FLAT.exec(url);
  if (f && !/-(640|1080)$/.test(f[1])) return `${scope}/legacy/${f[1]}.webp`;
  return null;
}

async function main() {
  const driver = storageDriver();
  if (driver === "local") {
    console.error("No cloud storage is configured. Set CLOUDINARY_URL in the server's .env first.");
    process.exit(1);
  }

  // Old URL -> { key, scope, file }
  const moves = new Map();
  for (const [table, col, scope] of COLUMNS) {
    if (!tableExists(table)) continue;
    for (const { u } of db.prepare(`SELECT DISTINCT ${col} AS u FROM ${table} WHERE ${col} LIKE '/uploads/%'`).all()) {
      const key = targetKey(u, scope);
      if (key && !moves.has(u)) moves.set(u, { key, scope, file: path.join(uploadsDir, u.slice("/uploads/".length)) });
    }
  }
  for (const [table, col] of TEXT_COLUMNS) {
    if (!tableExists(table)) continue;
    for (const { t } of db.prepare(`SELECT ${col} AS t FROM ${table} WHERE ${col} LIKE '%/uploads/%'`).all()) {
      for (const m of String(t).matchAll(/\/uploads\/[A-Za-z0-9_/-]+\.webp/g)) {
        const key = targetKey(m[0], "blog");
        if (key && !moves.has(m[0])) moves.set(m[0], { key, scope: "blog", file: path.join(uploadsDir, m[0].slice("/uploads/".length)) });
      }
    }
  }

  console.log(`Storage: ${driver}. ${moves.size} image(s) to move.${apply ? "" : " (dry run, add --apply to move them)"}`);
  const done = new Map();
  let failed = 0;
  for (const [oldUrl, m] of moves) {
    if (!fs.existsSync(m.file)) {
      console.warn(`  missing on disk, skipped: ${oldUrl}`);
      failed += 1;
      continue;
    }
    console.log(`  ${oldUrl} -> ${urlFor(m.key)}`);
    if (!apply) continue;
    try {
      const main = fs.readFileSync(m.file);
      let bytes = 0;
      const keys = variantKeys(m.key);
      for (let i = 0; i < keys.length; i += 1) {
        let data = main;
        if (i > 0) {
          // The smaller copy sits next to the original; make it again if it is missing.
          const copy = m.file.replace(/\.webp$/, `-${VARIANT_WIDTHS[i - 1]}.webp`);
          data = fs.existsSync(copy)
            ? fs.readFileSync(copy)
            : await sharp(main).resize({ width: VARIANT_WIDTHS[i - 1], height: VARIANT_WIDTHS[i - 1], fit: "inside", withoutEnlargement: true }).webp({ quality: 84 }).toBuffer();
        }
        await putFile(keys[i], data);
        bytes += data.length;
      }
      db.prepare("INSERT OR IGNORE INTO media_files (key, scope, bytes) VALUES (?, ?, ?)").run(m.key, m.scope, bytes);
      done.set(oldUrl, urlFor(m.key));
    } catch (e) {
      console.error(`  FAILED ${oldUrl}: ${e.message}`);
      failed += 1;
    }
  }
  if (!apply) return;

  // Point every row at the new addresses in one transaction.
  const update = db.transaction(() => {
    let rows = 0;
    for (const [table, col] of COLUMNS) {
      if (!tableExists(table)) continue;
      const stmt = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`);
      for (const [from, to] of done) rows += stmt.run(to, from).changes;
    }
    for (const [table, col] of TEXT_COLUMNS) {
      if (!tableExists(table)) continue;
      for (const r of db.prepare(`SELECT rowid AS id, ${col} AS t FROM ${table} WHERE ${col} LIKE '%/uploads/%'`).all()) {
        let t = r.t;
        for (const [from, to] of done) t = t.split(from).join(to);
        if (t !== r.t) rows += db.prepare(`UPDATE ${table} SET ${col} = ? WHERE rowid = ?`).run(t, r.id).changes;
      }
    }
    return rows;
  });
  const rows = update();
  console.log(`Moved ${done.size} image(s), updated ${rows} database row(s), ${failed} problem(s). Local copies were kept.`);
  if (failed) process.exitCode = 1;
}

main();
