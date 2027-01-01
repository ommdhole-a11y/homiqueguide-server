// Papers open only through the links given to the owner and to staff.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-files-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", SMS_PROVIDER: "" });

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const bcrypt = (await import("bcryptjs")).default;
const sharp = (await import("sharp")).default;

let server, base, adminToken, n = 0;
const open = async (url) => (await fetch(base + url)).status;
const jpg = () => sharp({ create: { width: 900, height: 700, channels: 3, background: "#456" } }).jpeg().toBuffer();
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

before(async () => {
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('admin1', 'Admin', 'admin@test.dev', ?, 'admin')").run(bcrypt.hashSync("AdminPass1", 4));
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await (await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "admin@test.dev", password: "AdminPass1" }) })).json()).token;
});
after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => resetRateLimits());

async function owner() {
  n++;
  const h = { "Content-Type": "application/json", "X-HQ-Client": "1" };
  const r = await fetch(`${base}/api/account/register`, { method: "POST", headers: h, body: JSON.stringify({ name: "Asha Owner", email: `o${n}@test.dev`, phone: `98111000${10 + n}`, password: "Secret123", confirmPassword: "Secret123", accountType: "owner", acceptTerms: true }) });
  assert.equal(r.status, 201);
  h.Cookie = r.headers.getSetCookie()[0].split(";")[0];
  const call = async (method, url, body) => {
    const x = await fetch(base + url, { method, headers: h, body: body && JSON.stringify(body) });
    return { status: x.status, body: await x.json() };
  };
  const upload = async (buf, name, query = "") => {
    const fd = new FormData();
    fd.append("file", new Blob([buf]), name);
    return (await (await fetch(`${base}/api/app/uploads${query}`, { method: "POST", headers: { "X-HQ-Client": "1", Cookie: h.Cookie }, body: fd })).json()).data;
  };
  const listing = async () => (await call("POST", "/api/app/properties", { region: "India", purpose: "sale", category: "residential", type: "apartment", city: "Pune", locality: "Baner" })).body.data;
  return { call, upload, listing };
}
const later = () => db.prepare("UPDATE private_uploads SET created_at = 0").run();

test("listing papers: closed without a link, open with the owner's or staff's link, for every size", async () => {
  const a = await owner();
  const p = await a.listing();
  const paper = await a.upload(await jpg(), "deed.jpg");
  const pdfPaper = await a.upload(pdf, "deed.pdf");
  assert.equal(await open(pdfPaper.url), 403, "a PDF is closed from the start");
  assert.equal(await open(pdfPaper.viewUrl), 200);
  const saved = await a.call("PUT", `/api/app/properties/${p.id}/media`, { items: [paper, pdfPaper].map((f) => ({ kind: "document", url: f.url })) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const [one] = saved.body.data.documents;
  assert.equal(one.url, paper.url);
  for (const size of ["", "-640", "-1080"]) {
    const file = one.url.replace(".webp", `${size}.webp`);
    assert.equal(await open(file), 403, file);
    assert.equal(await open(file.replace("/uploads/", "/uploads/%2e/")), 403);
    assert.equal(await open(file + one.viewUrl.slice(one.viewUrl.indexOf("?"))), 200);
  }
  assert.equal(await open(`${pdfPaper.url}${one.viewUrl.slice(one.viewUrl.indexOf("?"))}`), 403, "one file's link does not open another");
  assert.equal(await open(`${one.url}?t=zzzzzzzzz.${"0".repeat(64)}`), 403);
  const staff = await (await fetch(`${base}/api/admin/listings/${p.id}`, { headers: { Authorization: `Bearer ${adminToken}` } })).json();
  assert.equal(await open(staff.data.documents[0].viewUrl), 200);
});

test("nobody can take another person's paper, or make a paper public", async () => {
  const a = await owner(), b = await owner();
  const mine = await a.listing(), theirs = await b.listing();
  const paper = await a.upload(await jpg(), "deed.jpg");
  const put = (who, p, kind) => who.call("PUT", `/api/app/properties/${p.id}/media`, { items: [{ kind, url: paper.url }] });
  assert.equal((await put(b, theirs, "document")).status, 400);
  assert.equal((await put(a, mine, "document")).status, 200);
  assert.equal((await put(b, theirs, "document")).status, 400);
  assert.equal((await b.call("POST", `/api/app/properties/${theirs.id}/verify-document`, { documentUrl: paper.url, noAadhaar: true })).status, 400);
  assert.equal((await put(a, mine, "image")).status, 400);
  assert.equal((await a.call("PATCH", "/api/account/me", { profile: { avatarUrl: paper.url } })).status, 400);
  assert.equal((await put(a, mine, "document")).status, 200, "saving the same list again works");
});

test("verification papers reach staff with a working link", async () => {
  const a = await owner();
  const paper = await a.upload(pdf, "rera.pdf");
  assert.equal((await a.call("POST", "/api/app/verification", { reraNumber: "P521000", documentUrl: paper.url })).status, 201);
  const list = await (await fetch(`${base}/api/admin/verifications`, { headers: { Authorization: `Bearer ${adminToken}` } })).json();
  const v = list.data.find((x) => x.document_url === paper.url);
  assert.deepEqual([await open(v.document_url), await open(v.viewUrl)], [403, 200]);
});

test("avatars, logos, covers, floor plans and article pictures stay open", async () => {
  const a = await owner();
  const p = await a.listing();
  const face = await a.upload(await jpg(), "me.jpg");
  assert.equal(await open(face.url), 200, "preview before saving");
  assert.equal((await a.call("PATCH", "/api/account/me", { profile: { avatarUrl: face.url } })).status, 200);
  const plan = await a.upload(pdf, "plan.pdf", "?use=listing");
  assert.equal((await a.call("PUT", `/api/app/properties/${p.id}/media`, { items: [{ kind: "floor_plan", url: plan.url }] })).status, 200);
  const loose = await a.upload(await jpg(), "x.jpg");
  const inText = await a.upload(await jpg(), "y.jpg");
  db.prepare("UPDATE blog_posts SET content = ? WHERE id = (SELECT id FROM blog_posts LIMIT 1)").run(`<p><img src="${inText.url}"></p>`);
  later();
  assert.equal(await open(face.url), 200);
  assert.equal(await open(face.url.replace(".webp", "-640.webp")), 200);
  assert.equal(await open(plan.url), 200);
  assert.equal(await open(inText.url), 200);
  assert.equal(await open(loose.url), 403, "a file nobody uses closes after an hour");
  const r = await fetch(base + face.url);
  assert.match(r.headers.get("cache-control"), /immutable/);
  assert.equal(await open("/uploads/nothing-here.webp"), 404);
});
