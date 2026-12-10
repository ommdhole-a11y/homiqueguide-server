import { Router } from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import { nanoid } from "nanoid";
import { uploadsDir } from "../db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

const MAX_BYTES = 5 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

// Decide the type from the file's own bytes, not the name or the browser's
// claim, so only real raster images are stored (no SVG/HTML).
function detectImageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(buf.toString("ascii", 8, 12))) return "avif";
  return null;
}

router.post("/", requireAuth, (req, res) => {
  upload.single("file")(req, res, (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Image must be 5 MB or smaller." : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "No file uploaded (field name: file)." });

    const ext = detectImageType(req.file.buffer);
    if (!ext) return res.status(400).json({ error: "Only JPG, PNG, WebP or AVIF images are allowed." });

    const name = `${nanoid(16)}.${ext}`;
    fs.writeFileSync(path.join(uploadsDir, name), req.file.buffer);
    res.status(201).json({ data: { url: `/uploads/${name}`, size: req.file.size } });
  });
});

// Removes an uploaded file if it is one of ours and nothing references it.
export function deleteUploadIfUnused(url, isStillUsed) {
  const match = /^\/uploads\/([A-Za-z0-9_-]+\.(?:jpg|png|webp|avif))$/.exec(url || "");
  if (!match || isStillUsed(url)) return;
  fs.rm(path.join(uploadsDir, match[1]), { force: true }, () => {});
}

export default router;
