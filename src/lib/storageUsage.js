// How much room pictures and data take: our own list of files, the image
// store's own figures, and the server's disk.
import fs from "fs";
import path from "path";
import db, { dataDir, uploadsDir } from "../db.js";
import { accountUsage, storageDriver, urlFor } from "./storage.js";

const folderBytes = (dir) => {
  let files = 0, bytes = 0;
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else { files++; bytes += fs.statSync(p).size; } } };
  if (fs.existsSync(dir)) walk(dir);
  return { files, bytes };
};
const small = (key) => urlFor(key.replace(/\.webp$/, "-640.webp"));

let cache = { at: 0, value: null };
export async function storageUsage(fresh = false) {
  // The image store updates its figures a few times a day; ask at most every 10 minutes.
  if (!cache.value || Date.now() - cache.at > (fresh ? 30_000 : 600_000)) {
    try { cache = { at: Date.now(), value: await accountUsage() }; } catch (e) { cache = { at: Date.now(), value: { error: "The image store did not answer." } }; console.error("Storage usage failed:", e.message); }
  }
  const rows = (order) => db.prepare(`SELECT key, scope, bytes, created_at FROM media_files ORDER BY ${order} LIMIT 12`).all().map((r) => ({ ...r, url: urlFor(r.key), thumb: small(r.key) }));
  const disk = fs.statfsSync(dataDir);
  const db0 = db.name;
  return {
    driver: storageDriver(),
    account: cache.value,
    total: db.prepare("SELECT COUNT(*) images, COALESCE(SUM(bytes), 0) bytes FROM media_files").get(),
    scopes: db.prepare("SELECT scope, COUNT(*) images, SUM(bytes) bytes FROM media_files GROUP BY scope ORDER BY bytes DESC").all(),
    months: db.prepare("SELECT substr(created_at, 1, 7) month, COUNT(*) images, SUM(bytes) bytes FROM media_files GROUP BY month ORDER BY month DESC LIMIT 12").all(),
    biggest: rows("bytes DESC"), latest: rows("created_at DESC"),
    server: {
      disk: { total: disk.blocks * disk.bsize, free: disk.bavail * disk.bsize },
      database: ["", "-wal"].reduce((n, x) => n + (fs.existsSync(db0 + x) ? fs.statSync(db0 + x).size : 0), 0),
      documents: folderBytes(uploadsDir), backups: folderBytes(path.join(dataDir, "backups")),
    },
  };
}
