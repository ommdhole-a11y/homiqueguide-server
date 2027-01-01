// Who may open a file kept directly in data/uploads (<id>.webp, <id>.pdf).
// Verification papers and listing documents sit there next to avatars, logos
// and floor plans, which are public. A private file opens only with a signed,
// short-lived link, and the API gives those links only to the listing's own
// people and to staff (viewUrl in the responses).

import db from "../db.js";
import { hashSecret, safeEqual } from "./security.js";

const LINK_MS = 2 * 60 * 60_000;
const PREVIEW_MS = 60 * 60_000;
const FLAT = /^([A-Za-z0-9_-]+?)(-640|-1080)?\.(webp|pdf|jpg|png|avif)$/;

// Columns that show a picture to everyone. Floor plans may be PDFs.
const PUBLIC_COLUMNS = [
  ["user_profiles", "avatar_url"], ["organizations", "logo_url"], ["projects", "cover_url"], ["properties", "cover_url"],
  ["builders", "logo_url"], ["builders", "cover_url"], ["banners", "image_url"], ["banners", "mobile_image_url"],
  ["blog_posts", "cover_url"], ["news_posts", "cover_url"],
];
const ARTICLES = ["blog_posts", "news_posts"];

// "/uploads/<id>-640.webp" and "<id>-640.webp" both give "/uploads/<id>.webp".
function original(file) {
  const m = FLAT.exec(String(file || "").replace(/^\/uploads\//, ""));
  return m ? `/uploads/${m[1]}.${m[3]}` : null;
}

const asDocument = (url) =>
  db.prepare("SELECT 1 FROM verification_requests WHERE document_url = ? LIMIT 1").get(url) ||
  db.prepare("SELECT 1 FROM property_media WHERE url = ? AND kind = 'document' LIMIT 1").get(url);

const asPublic = (url) =>
  db.prepare("SELECT 1 FROM property_media WHERE url = ? AND kind <> 'document' LIMIT 1").get(url) ||
  PUBLIC_COLUMNS.some(([t, c]) => db.prepare(`SELECT 1 FROM ${t} WHERE ${c} = ? LIMIT 1`).get(url)) ||
  ARTICLES.some((t) => db.prepare(`SELECT 1 FROM ${t} WHERE instr(content, ?) > 0 LIMIT 1`).get(url.replace(/\.\w+$/, "")));

const uploadOf = (url) => db.prepare("SELECT user_id, created_at FROM private_uploads WHERE url = ?").get(url);

// Remembers who uploaded a file, so nobody can attach someone else's paper to
// their own listing and get a link to it that way.
export function rememberUpload(url, userId) {
  db.prepare("INSERT OR REPLACE INTO private_uploads (url, user_id, created_at) VALUES (?, ?, ?)").run(url, userId, Date.now());
}

// For a file name in data/uploads: may anyone open it without a signed link?
export function isOpenFile(name) {
  const url = original(name);
  if (!url) return false;
  if (asDocument(url)) return false;
  if (asPublic(url)) return true;
  // Just uploaded and not saved yet: a new avatar or logo is previewed first. PDFs never are.
  const up = uploadOf(url);
  return Boolean(up && !url.endsWith(".pdf") && Date.now() - up.created_at < PREVIEW_MS);
}

const mark = (url, exp) => hashSecret(`file:${url}:${exp}`);

// A link that opens the file (and its smaller copies) for two hours.
export function signedUrl(url) {
  const base = original(url);
  if (!base || url !== base) return url;
  const exp = (Date.now() + LINK_MS).toString(36);
  return `${url}?t=${exp}.${mark(base, exp)}`;
}

export function signatureOk(name, token) {
  const base = original(name);
  const [exp, sig] = String(token || "").split(".");
  return Boolean(base && exp && sig && parseInt(exp, 36) > Date.now() && safeEqual(sig, mark(base, exp)));
}

// May this person use the file as a paper (document, verification, brochure)?
// Yes for their own upload, for a file already on this listing, and for files
// from before uploads were remembered that no one else uses.
export function mayUseDocument(url, { userId, staff = false, propertyId = "" } = {}) {
  if (staff) return !asPublic(url);
  if (db.prepare("SELECT 1 FROM property_media WHERE url = ? AND property_id = ? AND kind = 'document'").get(url, propertyId)) return true;
  if (asPublic(url)) return false;
  const up = uploadOf(url);
  if (up) return up.user_id === userId;
  return !asDocument(url);
}

// A paper must not become an avatar, logo or photo: that would open it to everyone.
export const mayShowPublicly = (url) => !url || !asDocument(url);
