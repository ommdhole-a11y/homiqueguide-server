// 64-bit difference hash of a photo: near-identical pictures (resized,
// recompressed) differ in only a few bits. Made on the server from the file
// itself, so an uploader cannot send a false one.
import sharp from "sharp";
import fs from "fs";
import path from "path";
import db, { uploadsDir } from "../../db.js";
import { keyFromUrl, storageDriver, urlFor } from "../storage.js";

export const NEAR = 6; // fewer differing bits than this = same photo

export async function dHash(input) {
  const px = await sharp(input).rotate().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let h = 0n;
  let contrast = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const a = px[y * 9 + x];
      const b = px[y * 9 + x + 1];
      contrast += Math.abs(a - b);
      h = (h << 1n) | (a > b ? 1n : 0n);
    }
  }
  // Blank or near-blank pictures would match each other: no hash for them.
  return contrast < 64 ? null : h.toString(16).padStart(16, "0");
}

export function hamming(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

const hashOf = (url) => {
  const key = keyFromUrl(url);
  return key ? db.prepare("SELECT phash FROM media_files WHERE key = ?").get(key)?.phash || null : null;
};

// Photos uploaded before hashes existed get one here, a few each night.
// "" means the photo is too plain to compare.
export async function hashOldPhotos(max = 200) {
  for (const { key } of db.prepare("SELECT key FROM media_files WHERE scope = 'properties' AND phash IS NULL LIMIT ?").all(max)) {
    try {
      const buf = storageDriver() === "local" ? fs.readFileSync(path.join(uploadsDir, key)) : await fetch(urlFor(key), { signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))));
      db.prepare("UPDATE media_files SET phash = ? WHERE key = ?").run((await dHash(Buffer.from(buf))) || "", key);
    } catch (e) {
      console.error("Photo hash failed:", key, e.message);
    }
  }
}

// Photos of this listing that also appear in somebody else's listing.
export function duplicatePhotos(p) {
  const mine = db.prepare("SELECT url FROM property_media WHERE property_id = ? AND kind = 'image'").all(p.id).map((m) => hashOf(m.url)).filter(Boolean);
  if (!mine.length) return { known: false, matches: [] };
  const others = db
    .prepare(
      `SELECT m.url, x.id, x.title FROM property_media m JOIN properties x ON x.id = m.property_id
       WHERE m.kind = 'image' AND x.deleted_at IS NULL AND x.id <> @id
         AND IFNULL(x.organization_id, IFNULL(x.owner_user_id, 'staff')) <> @who`
    )
    .all({ id: p.id, who: p.organization_id || p.owner_user_id || "staff" });
  const seen = new Map();
  for (const o of others) {
    const h = hashOf(o.url);
    if (h && mine.some((x) => hamming(x, h) < NEAR)) seen.set(o.id, { id: o.id, title: o.title });
  }
  return { known: true, matches: [...seen.values()] };
}
