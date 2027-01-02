import { Router } from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import sharp from "sharp";
import { nanoid } from "nanoid";
import db, { uploadsDir } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { PUBLIC_SCOPES, putFile, removeFiles, urlFor, keyFromUrl } from "../lib/storage.js";
import { listingImageName, seoSlug } from "../lib/seo.js";
import { rememberUpload, signedUrl } from "../lib/privateFiles.js";
import { dHash } from "../lib/trust/phash.js";

const router = Router();

// Source files may be large camera photos; they are shrunk before saving.
// Photos are never cropped: the whole picture is kept and only scaled down so
// its longer side is at most MAX_SIDE (portrait photos stay portrait).
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 1920;
// Smaller copies for cards, phones and the blurred backdrop. Each upload is
// saved as <id>.webp plus <id>-<w>.webp, each fitting inside a w x w box.
export const VARIANT_WIDTHS = [640, 1080];
// 84 keeps fine detail (tiles, text on hoardings) sharp; files stay well under JPEG size.
const QUALITY = 84;

sharp.concurrency(1); // the VPS has a single core
sharp.cache(false);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

// Decide the type from the file's own bytes, not the name or the browser's
// claim, so only real raster images are accepted (no SVG/HTML).
export function isRasterImage(buf) {
  if (buf.length < 12) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // jpg
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // png
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return true;
  if (buf.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(buf.toString("ascii", 8, 12))) return true;
  if (buf.toString("ascii", 0, 3) === "GIF") return true;
  return false;
}

async function toWebp(input, side) {
  return sharp(input, { limitInputPixels: 60_000_000 })
    .rotate() // respect phone EXIF orientation, then drop the metadata
    .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
    .webp({ quality: QUALITY, effort: 4, smartSubsample: true })
    .toBuffer({ resolveWithObject: true });
}

export const variantKeys = (key) => [key, ...VARIANT_WIDTHS.map((w) => key.replace(/.webp$/, `-${w}.webp`))];

// Converts a photo to WebP, stores it with its smaller copies under
// <scope>/<yyyy>/<mm>/<id>.webp and returns the main file's details.
// folder/name: search-friendly location for the file (see lib/seo.js);
// without them the file goes to <scope>/<yyyy>/<mm>/<random id>.webp.
export async function saveAsWebp(input, { scope = "properties", id = nanoid(16), by = null, folder = "", name = "" } = {}) {
  if (!PUBLIC_SCOPES.includes(scope)) throw new Error("Unknown upload scope.");
  const now = new Date();
  const dated = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const key = `${scope}/${folder || dated}/${name || id}.webp`;
  const main = await toWebp(input, MAX_SIDE);
  const files = [[key, main.data]];
  for (const w of VARIANT_WIDTHS) files.push([variantKeys(key)[files.length], (await toWebp(main.data, w)).data]);
  const written = [];
  try {
    for (const [k, data] of files) {
      written.push(k); // first: a save that ran out of time may still have arrived
      await putFile(k, data);
    }
  } catch (e) {
    removeFiles(written).catch(() => {});
    throw e;
  }
  const phash = scope === "properties" ? await dHash(main.data).catch(() => null) : null;
  db.prepare("INSERT OR IGNORE INTO media_files (key, scope, bytes, created_by, phash) VALUES (?, ?, ?, ?, ?)").run(
    key, scope, files.reduce((n, [, d]) => n + d.length, 0), by, phash
  );
  return { url: urlFor(key), width: main.info.width, height: main.info.height, size: main.data.length };
}

// Private copy on the API server only (verification papers, listing
// documents): flat data/uploads/<id>.webp, never sent to public storage.
export async function savePrivateWebp(input, by, id = nanoid(16)) {
  const main = await toWebp(input, MAX_SIDE);
  const files = [[`${id}.webp`, main.data]];
  for (const w of VARIANT_WIDTHS) files.push([`${id}-${w}.webp`, (await toWebp(main.data, w)).data]);
  for (const [name, data] of files) fs.writeFileSync(path.join(uploadsDir, name), data);
  rememberUpload(`/uploads/${id}.webp`, by);
  return { url: `/uploads/${id}.webp`, viewUrl: signedUrl(`/uploads/${id}.webp`), width: main.info.width, height: main.info.height, size: main.data.length };
}

router.post("/", requireAuth, (req, res) => {
  upload.single("file")(req, res, async (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Image must be 15 MB or smaller." : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "No file uploaded (field name: file)." });
    // ?scope=properties|banners|blog -> public image storage
    // ?scope=document                -> kept on the API server (PDFs always are)
    const scope = req.query.scope === "document" ? "document" : PUBLIC_SCOPES.includes(req.query.scope) ? req.query.scope : "banners";
    const isPdf = req.file.buffer.toString("ascii", 0, 5) === "%PDF-";
    if (isPdf && ["properties", "document"].includes(scope)) {
      if (req.file.size > 10 * 1024 * 1024) return res.status(400).json({ error: "PDF must be 10 MB or smaller." });
      const name = `${nanoid(20)}.pdf`;
      fs.writeFileSync(path.join(uploadsDir, name), req.file.buffer);
      rememberUpload(`/uploads/${name}`, req.user.id);
      return res.status(201).json({ data: { url: `/uploads/${name}`, viewUrl: signedUrl(`/uploads/${name}`), kind: "pdf", size: req.file.size } });
    }
    if (!isRasterImage(req.file.buffer)) {
      return res.status(400).json({ error: "Only JPG, PNG, WebP, AVIF or GIF images are allowed." });
    }

    try {
      // ?property=<id> (listing photos) or ?name=<title> (banners, blog) gives a search-friendly file name.
      let named = {};
      if (scope === "properties" && req.query.property) {
        const p = db.prepare("SELECT * FROM properties WHERE id = ?").get(String(req.query.property));
        if (p) named = listingImageName(p);
      } else if (scope !== "document" && req.query.name) {
        const base = seoSlug(String(req.query.name).slice(0, 200), 60);
        if (base) named = { folder: scope === "banners" ? "home" : "posts", name: `${base}-${nanoid(6).toLowerCase().replace(/[^a-z0-9]/g, "x")}` };
      }
      const saved = scope === "document" ? await savePrivateWebp(req.file.buffer, req.user.id) : await saveAsWebp(req.file.buffer, { scope, by: req.user.id, ...named });
      res.status(201).json({ data: { ...saved, kind: "image", originalSize: req.file.size } });
    } catch (e) {
      if (e.name === "TimeoutError" || e.name === "AbortError") return res.status(503).json({ error: "The image store is not answering. Please try again in a few minutes." });
      res.status(400).json({ error: "This image could not be processed. Please try another file." });
    }
  });
});

// Removes an uploaded file (and its smaller copies) if nothing references it.
export function deleteUploadIfUnused(url, isStillUsed) {
  const key = keyFromUrl(url);
  if (key) {
    if (isStillUsed(url)) return;
    removeFiles(variantKeys(key)).catch(() => {});
    db.prepare("DELETE FROM media_files WHERE key = ?").run(key);
    return;
  }
  const match = /^\/uploads\/([A-Za-z0-9_-]+)\.(jpg|png|webp|avif)$/.exec(url || "");
  if (!match || isStillUsed(url)) return;
  const [, id, ext] = match;
  const names = [`${id}.${ext}`, ...VARIANT_WIDTHS.map((w) => `${id}-${w}.webp`)];
  for (const name of names) fs.rm(path.join(uploadsDir, name), { force: true }, () => {});
}

export default router;
