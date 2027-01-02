// Where public images (listing photos, banners, blog images) are kept.
//
// Three drivers with the same interface:
//   - "cloudinary": a Cloudinary account, served from res.cloudinary.com.
//                   Used when CLOUDINARY_URL (cloudinary://<api_key>:<api_secret>@<cloud_name>)
//                   is set on the server.
//   - "r2":         a Cloudflare R2 bucket (S3 API), served from MEDIA_PUBLIC_URL.
//                   Used when all R2_* variables and MEDIA_PUBLIC_URL are set.
//   - "local":      files under data/uploads/<key>, served by the API at /uploads/<key>.
// The secrets live only in the server's environment, never in code.
//
// Keys look like properties/pune/3-bhk-flat-for-sale-in-baner-pune-k7x2p9.webp
// (search-friendly, see lib/seo.js) or <scope>/<yyyy>/<mm>/<id>.webp when there
// is no listing to name it after. media_files keeps track of every key.
// Private files (verification documents, listing PDFs) never come here.

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { uploadsDir } from "../db.js";

export const PUBLIC_SCOPES = ["properties", "banners", "blog"];

// How long one save or delete at the image store may take.
const limit = () => AbortSignal.timeout(20_000);

const env = (k) => (process.env[k] || "").trim();

// cloudinary://<api_key>:<api_secret>@<cloud_name>, as shown on the Cloudinary dashboard.
function cloudinary() {
  const m = /^cloudinary:\/\/([^:\s]+):([^@\s]+)@([A-Za-z0-9_-]+)\/?$/.exec(env("CLOUDINARY_URL"));
  return m ? { apiKey: m[1], apiSecret: m[2], cloud: m[3] } : null;
}

export function storageDriver() {
  if (cloudinary()) return "cloudinary";
  const ready = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "MEDIA_PUBLIC_URL"].every(env);
  return ready ? "r2" : "local";
}

export const mediaBaseUrl = () => {
  const c = cloudinary();
  if (c) return `https://res.cloudinary.com/${c.cloud}/image/upload`;
  return env("MEDIA_PUBLIC_URL").replace(/\/+$/, "");
};

// Cloudinary names a file by its public id: the key without ".webp". Uploads
// are signed with the API secret (SHA-1 of the sorted parameters + secret).
const publicId = (key) => key.replace(/\.webp$/, "");
function signed(params, apiSecret) {
  const text = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
  return { ...params, signature: crypto.createHash("sha1").update(text + apiSecret).digest("hex") };
}

async function cloudinaryPut(key, body, contentType) {
  const c = cloudinary();
  const params = signed({ overwrite: "true", public_id: publicId(key), timestamp: Math.floor(Date.now() / 1000) }, c.apiSecret);
  const form = new FormData();
  form.append("file", new Blob([body], { type: contentType }), key.split("/").pop());
  form.append("api_key", c.apiKey);
  for (const [k, v] of Object.entries(params)) form.append(k, String(v));
  const r = await fetch(`https://api.cloudinary.com/v1_1/${c.cloud}/image/upload`, { method: "POST", body: form, signal: limit() });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(`Cloudinary upload failed (${r.status}): ${j.error?.message || "unknown error"}`);
  }
}

async function cloudinaryRemove(keys) {
  const c = cloudinary();
  const auth = "Basic " + Buffer.from(`${c.apiKey}:${c.apiSecret}`).toString("base64");
  for (let i = 0; i < keys.length; i += 100) {
    const q = new URLSearchParams([["invalidate", "true"], ...keys.slice(i, i + 100).map((k) => ["public_ids[]", publicId(k)])]);
    const r = await fetch(`https://api.cloudinary.com/v1_1/${c.cloud}/resources/image/upload?${q}`, { method: "DELETE", headers: { Authorization: auth }, signal: limit() });
    if (!r.ok) throw new Error(`Cloudinary delete failed (${r.status})`);
  }
}

// What the image store itself reports: room, traffic and the plan's limit.
export async function accountUsage() {
  if (storageDriver() !== "cloudinary") return null;
  const c = cloudinary();
  const r = await fetch(`https://api.cloudinary.com/v1_1/${c.cloud}/usage`, { headers: { Authorization: "Basic " + Buffer.from(`${c.apiKey}:${c.apiSecret}`).toString("base64") }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Cloudinary usage failed (${r.status})`);
  const u = await r.json();
  return {
    plan: u.plan, updated: u.last_updated, files: u.resources ?? u.objects?.usage ?? null, storage: u.storage?.usage ?? null, bandwidth: u.bandwidth?.usage ?? null, transformations: u.transformations?.usage ?? null,
    credits: u.credits ? { used: u.credits.usage, limit: u.credits.limit, percent: u.credits.used_percent, storage: u.storage?.credits_usage ?? 0, bandwidth: u.bandwidth?.credits_usage ?? 0, transformations: u.transformations?.credits_usage ?? 0 } : null,
  };
}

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
  return storageDriver() === "local" ? `/uploads/${key}` : `${mediaBaseUrl()}/${key}`;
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
  if (storageDriver() === "cloudinary") return cloudinaryPut(key, body, contentType);
  if (storageDriver() === "r2") {
    const { s3, PutObjectCommand } = await r2();
    await s3.send(
      new PutObjectCommand({
        Bucket: env("R2_BUCKET"),
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: "public, max-age=31536000, immutable",
      }),
      { abortSignal: limit() }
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
  if (storageDriver() === "cloudinary") return cloudinaryRemove(list);
  if (storageDriver() === "r2") {
    const { s3, DeleteObjectsCommand } = await r2();
    for (let i = 0; i < list.length; i += 1000) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: env("R2_BUCKET"),
          Delete: { Objects: list.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
        }),
        { abortSignal: limit() }
      );
    }
    return;
  }
  for (const key of list) fs.rmSync(path.join(uploadsDir, key), { force: true });
}

// Quick check used by the setup script: can we write and delete in the bucket?
export async function checkStorage() {
  const key = `blog/2000/01/healthcheck-${Date.now()}.webp`;
  // A real 1x1 picture: Cloudinary refuses anything that is not an image.
  const { default: sharp } = await import("sharp");
  const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).webp().toBuffer();
  await putFile(key, pixel);
  await removeFiles([key]);
  return { driver: storageDriver(), base: storageDriver() === "local" ? "/uploads" : mediaBaseUrl() };
}
