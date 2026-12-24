// IndexNow: only new or changed pages are sent, and a refusal is tried again.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-indexnow-"));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = "test";
const { default: db } = await import("../src/db.js");
const { submitChanged } = await import("../src/lib/indexNow.js");
after(() => { db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const HOST = "homiqueguide.com";
let day = "2026-12-01", status = 200, sent = [];
const get = async (url, opts) => {
  if (opts.method === "POST") { sent.push(JSON.parse(opts.body)); return new Response("", { status }); }
  if (url.endsWith("/sitemap.xml")) return new Response(`<sitemapindex><sitemap><loc>https://${HOST}/a.xml</loc></sitemap></sitemapindex>`);
  return new Response(`<urlset><url><loc>https://${HOST}/</loc></url><url><loc>https://${HOST}/blog</loc><lastmod>${day}</lastmod><image:image><image:loc>https://${HOST}/x.jpg</image:loc></image:image></url><url><loc>https://other.com/</loc></url></urlset>`);
};

test("sends each page once, then only what changed", async () => {
  status = 403;
  await assert.rejects(submitChanged(HOST, get));
  status = 200;
  assert.equal(await submitChanged(HOST, get), 2);
  assert.deepEqual(sent.at(-1).urlList, [`https://${HOST}/`, `https://${HOST}/blog`]);
  assert.equal(await submitChanged(HOST, get), 0);
  day = "2026-12-24";
  assert.equal(await submitChanged(HOST, get), 1);
  assert.deepEqual(sent.at(-1).urlList, [`https://${HOST}/blog`]);
});
