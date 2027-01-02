// Link-preview picture for a listing: the cover photo as a 1200x630 JPEG
// (the size and format every chat app and social site accepts), shown whole
// over a blurred copy of itself so nothing is cropped away.
import fs from "fs";
import path from "path";
import sharp from "sharp";
import db from "../db.js";
import { uploadsDir } from "../db.js";
import { mediaBaseUrl } from "./storage.js";

const W = 1200;
const H = 630;
const cache = new Map(); // cover url -> jpeg, newest last
const CACHE_MAX = 40;

export async function readImage(url) {
  const u = String(url || "");
  if (u.startsWith("/uploads/")) {
    const file = path.resolve(uploadsDir, u.slice(9));
    if (!file.startsWith(path.resolve(uploadsDir) + path.sep)) return null;
    // The 1080 copy is plenty for 1200x630 and much faster to decode.
    const smaller = file.replace(/\.webp$/, "-1080.webp");
    if (fs.existsSync(smaller)) return fs.promises.readFile(smaller);
    return fs.existsSync(file) ? fs.promises.readFile(file) : null;
  }
  const base = mediaBaseUrl();
  if (base && u.startsWith(`${base}/`)) {
    const signal = AbortSignal.timeout(10_000); // for both tries together
    for (const candidate of [u.replace(/\.webp$/, "-1080.webp"), u]) {
      const r = await fetch(candidate, { signal }).catch(() => null);
      if (r?.ok) return Buffer.from(await r.arrayBuffer());
    }
  }
  return null;
}

export async function shareImage(property) {
  const cover =
    property.cover_url ||
    db.prepare("SELECT url FROM property_media WHERE property_id = ? AND kind = 'image' ORDER BY sort_order, created_at LIMIT 1").get(property.id)?.url;
  if (!cover) return null;
  if (cache.has(cover)) return cache.get(cover);
  const input = await readImage(cover);
  if (!input) return null;
  const bg = await sharp(input).resize(W, H, { fit: "cover" }).blur(30).modulate({ brightness: 0.7 }).toBuffer();
  const fg = await sharp(input).resize(W, H, { fit: "inside" }).toBuffer();
  const jpg = await sharp(bg).composite([{ input: fg, gravity: "center" }]).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  cache.set(cover, jpg);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return jpg;
}
