// Where public images (listing photos, banners, blog images) are kept.
//
// Two drivers with the same interface:
//   - "local": files under data/uploads/<key>, served by the API at /uploads/<key>
//   - "r2":    a Cloudflare R2 bucket (S3 API), served from MEDIA_PUBLIC_URL
// R2 is used when all R2_* variables and MEDIA_PUBLIC_URL are set.
//
// Keys look like properties/pune/3-bhk-flat-for-sale-in-baner-pune-k7x2p9.webp
// (search-friendly, see lib/seo.js) or <scope>/<yyyy>/<mm>/<id>.webp when there
// is no listing to name it after. media_files keeps track of every key.
// Private files (verification documents, listing PDFs) never come here.

import fs from "fs";
import path from "path";
import { uploadsDir } from "../db.js";

export const PUBLIC_SCOPES = ["properties", "banners", "blog"];

const env = (k) => (process.env[k] || "").trim();

export function storageDriver() {
  const ready = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "MEDIA_PUBLIC_URL"].every(env);
  return ready ? "r2" : "local";
}

export const mediaBaseUrl = () => env("MEDIA_PUBLIC_URL").replace(/\/+$/, "");

let client = null;
async function r2() {
  if (client) return client;
  const { S3Client, PutObjectCommand, DeleteObjectsCommand, HeadObjectCommand } = await import("@aws-sdk/client-s3");
  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env("R2_ACCESS_KEY_ID"), secretAccessKey: env("R2_SECRET_ACCESS_KEY") },
  });
  client = { s3, PutObjectCommand, DeleteObjectsCommand, HeadObjectCommand };
  return client;
}

const safeKey = (key) => {
  if (!/^(properties|banners|blog)\/([a-z0-9-]+\/){1,3}[A-Za-z0-9_-]+\.webp$/.test(key)) throw new Error(`Bad storage key: ${key}`);
  return key;
};

// Public URL for a key under the active driver.
export function urlFor(key) {
  return storageDriver() === "r2" ? `${mediaBaseUrl()}/${key}` : `/uploads/${key}`;
}

// The key behind a URL this storage gave out (either driver), or null.
export function keyFromUrl(url) {
  const u = String(url || "");
  const base = mediaBaseUrl();
  let rest = null;
  if (u.startsWith("/uploads/")) rest = u.slice(9);
  else if (base && u.startsWith(`${base}/`)) rest = u.slice(base.length + 1);
  if (!rest) return null;
  try {
    return safeKey(rest);
  } catch {
    return null;
  }
}

// Files are named once and never overwritten, so they can be cached for a year.
export async function putFile(key, body, contentType = "image/webp") {
  safeKey(key);
  if (storageDriver() === "r2") {
    const { s3, PutObjectCommand } = await r2();
    await s3.send(
      new PutObjectCommand({
        Bucket: env("R2_BUCKET"),
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: "public, max-age=31536000, immutable",
      })
    );
    return;
  }
  const full = path.join(uploadsDir, key);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

export async function removeFiles(keys) {
  const list = keys.filter(Boolean).map(safeKey);
  if (!list.length) return;
  if (storageDriver() === "r2") {
    const { s3, DeleteObjectsCommand } = await r2();
    for (let i = 0; i < list.length; i += 1000) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: env("R2_BUCKET"),
          Delete: { Objects: list.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
        })
      );
    }
    return;
  }
  for (const key of list) fs.rmSync(path.join(uploadsDir, key), { force: true });
}

// Quick check used by the setup script: can we write and delete in the bucket?
export async function checkStorage() {
  const key = `blog/2000/01/healthcheck-${Date.now()}.webp`;
  await putFile(key, Buffer.from("ok"));
  await removeFiles([key]);
  return { driver: storageDriver(), base: storageDriver() === "r2" ? mediaBaseUrl() : "/uploads" };
}
