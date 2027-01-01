// Uploads from signed-in dashboard users: photos (converted to WebP like the
// admin uploads) and PDF documents (brochures, floor plans, RERA papers).
// ?use=listing  -> listing photos / floor plans: public image storage (R2)
// anything else -> verification papers and listing documents: kept on the API server

import { Router } from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import { nanoid } from "nanoid";
import { uploadsDir } from "../../db.js";
import { saveAsWebp, savePrivateWebp } from "../uploads.js";
import { findPropertyFor, canEditProperty } from "../../lib/access.js";
import { listingImageName } from "../../lib/seo.js";
import { rememberUpload, signedUrl } from "../../lib/privateFiles.js";
import { rateLimit } from "../../lib/security.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
const perAccount = rateLimit({ name: "app-upload", limit: 120, windowMs: 60 * 60_000, key: (req) => req.account.id });

function kindOf(buf) {
  if (buf.length < 12) return null;
  if (buf.toString("ascii", 0, 5) === "%PDF-") return "pdf";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image";
  if (buf.toString("ascii", 4, 8) === "ftyp" && /avif|avis|heic|heix|mif1/.test(buf.toString("ascii", 8, 12))) return "image";
  return null;
}

router.post("/", perAccount, (req, res) => {
  upload.single("file")(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "File must be 15 MB or smaller." : "Upload failed." });
    if (!req.file) return res.status(400).json({ error: "Choose a file to upload." });
    const kind = kindOf(req.file.buffer);
    if (!kind) return res.status(400).json({ error: "Only photos (JPG, PNG, WebP, AVIF) and PDF files are allowed." });
    try {
      if (kind === "pdf") {
        if (req.file.size > 10 * 1024 * 1024) return res.status(400).json({ error: "PDF must be 10 MB or smaller." });
        const name = `${nanoid(20)}.pdf`;
        fs.writeFileSync(path.join(uploadsDir, name), req.file.buffer);
        rememberUpload(`/uploads/${name}`, req.account.id);
        return res.status(201).json({ data: { url: `/uploads/${name}`, viewUrl: signedUrl(`/uploads/${name}`), kind: "pdf", size: req.file.size } });
      }
      let saved;
      if (req.query.use === "listing") {
        // ?property=<id> names the file after the listing (search-friendly URL).
        const p = req.query.property ? findPropertyFor(req.account.id, String(req.query.property)) : null;
        const named = p && canEditProperty(req.account.id, p) ? listingImageName(p) : {};
        saved = await saveAsWebp(req.file.buffer, { scope: "properties", by: req.account.id, ...named });
      } else {
        saved = await savePrivateWebp(req.file.buffer, req.account.id);
      }
      res.status(201).json({ data: { ...saved, kind: "image" } });
    } catch {
      res.status(400).json({ error: "This file could not be processed. Please try another one." });
    }
  });
});

export default router;
