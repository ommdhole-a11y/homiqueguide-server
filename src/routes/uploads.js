import { Router } from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import sharp from "sharp";
import { nanoid } from "nanoid";
import { uploadsDir } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

// Source files may be large camera photos; they are shrunk before saving.
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_WIDTH = 1920;
// Smaller copies for phones and for the blurred hero backdrop. Each upload is
// saved as <id>.webp (up to 1920 px wide) plus <id>-<w>.webp for these widths.
export const VARIANT_WIDTHS = [640, 1080];
const QUALITY = 78;

sharp.concurrency(1); // the VPS has a single core
sharp.cache(false);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

// Decide the type from the file's own bytes, not the name or the browser's
// claim, so only real raster images are accepted (no SVG/HTML).
function isRasterImage(buf) {
  if (buf.length < 12) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // jpg
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // png
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return true;
  if (buf.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(buf.toString("ascii", 8, 12))) return true;
  if (buf.toString("ascii", 0, 3) === "GIF") return true;
  return false;
}

async function toWebp(input, width) {
  return sharp(input, { limitInputPixels: 60_000_000 })
    .rotate() // respect phone EXIF orientation, then drop the metadata
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: QUALITY, effort: 4, smartSubsample: true })
    .toBuffer({ resolveWithObject: true });
}

// Writes <id>.webp plus its smaller copies; returns the main file's details.
export async function saveAsWebp(input, id = nanoid(16)) {
  const written = [];
  try {
    const main = await toWebp(input, MAX_WIDTH);
    const files = [[`${id}.webp`, main.data]];
    for (const w of VARIANT_WIDTHS) files.push([`${id}-${w}.webp`, (await toWebp(main.data, w)).data]);
    for (const [name, data] of files) {
      fs.writeFileSync(path.join(uploadsDir, name), data);
      written.push(name);
    }
    return { url: `/uploads/${id}.webp`, width: main.info.width, height: main.info.height, size: main.data.length };
  } catch (e) {
    for (const name of written) fs.rm(path.join(uploadsDir, name), { force: true }, () => {});
    throw e;
  }
}

router.post("/", requireAuth, (req, res) => {
  upload.single("file")(req, res, async (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Image must be 15 MB or smaller." : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "No file uploaded (field name: file)." });
    if (!isRasterImage(req.file.buffer)) {
      return res.status(400).json({ error: "Only JPG, PNG, WebP, AVIF or GIF images are allowed." });
    }

    try {
      const saved = await saveAsWebp(req.file.buffer);
      res.status(201).json({ data: { ...saved, originalSize: req.file.size } });
    } catch {
      res.status(400).json({ error: "This image could not be processed. Please try another file." });
    }
  });
});

// Removes an uploaded file (and its smaller copies) if nothing references it.
export function deleteUploadIfUnused(url, isStillUsed) {
  const match = /^\/uploads\/([A-Za-z0-9_-]+)\.(jpg|png|webp|avif)$/.exec(url || "");
  if (!match || isStillUsed(url)) return;
  const [, id, ext] = match;
  const names = [`${id}.${ext}`, ...VARIANT_WIDTHS.map((w) => `${id}-${w}.webp`)];
  for (const name of names) fs.rm(path.join(uploadsDir, name), { force: true }, () => {});
}

export default router;
