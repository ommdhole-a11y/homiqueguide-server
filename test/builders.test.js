// Builder pages: shown only with the builder's permission, projects found by
// name, and enquiries that reach the right people only.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-builders-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", SMS_PROVIDER: "console" });
const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { ownPage } = await import("../src/lib/qrSubjects.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const sharp = (await import("sharp")).default;
const jsQR = (await import("jsqr")).default;
const jwt = (await import("jsonwebtoken")).default;

let server, base;
const token = (id) => jwt.sign({ sub: id }, process.env.JWT_SECRET);
async function call(method, url, body, as) {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", "X-HQ-Client": "1", ...(as ? { Authorization: `Bearer ${token(as)}` } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const project = (id, builder, x = {}) => db.prepare(`INSERT INTO properties (id, title, slug, region, city, type, category, purpose, price, status, moderation_status, builder_name, owner_user_id)
  VALUES (?, ?, ?, 'India', 'Pune', 'Apartment', 'residential', ?, 5000000, ?, 'approved', ?, ?)`).run(id, `Project ${id}`, id, x.purpose || "project", x.status || "Active", builder, x.owner || null);
const user = (id, role = "user") => db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)").run(id, id, `${id}@test.dev`, role);
const PAGE = { name: "Sahyog Homes", slug: "sahyog-homes", phone: "9876543210", highlights: ["Own land", "", "Two offices"], matchNames: ["Sahyog Homes Pvt Ltd"], active: true, agreed: true, agreedNote: "Email from the owner" };

before(async () => {
  user("admin1", "admin"); user("sahyog"); user("other");
  project("p1", "Sahyog Homes"); project("p2", " sahyog homes PVT LTD "); project("p3", "Another Group"); project("p4", "Sahyog Homes", { status: "Draft" }); project("p5", "Sahyog Homes", { owner: "other" });
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => resetRateLimits());

let id;
test("a page needs the builder's permission, a number and clean details", async () => {
  assert.equal((await call("POST", "/api/admin/builders", PAGE)).status, 401);
  const no = await call("POST", "/api/admin/builders", { ...PAGE, agreed: false, phone: "", website: "javascript:alert(1)", logoUrl: "javascript:x", since: 3000, userEmail: "nobody@test.dev" }, "admin1");
  assert.equal(no.status, 400);
  assert.deepEqual(Object.keys(no.body.fields).sort(), ["agreed", "logoUrl", "phone", "since", "userEmail", "website"]);
  const before = (await call("GET", "/api/admin/builders", null, "admin1")).body.data.suggestions;
  assert.deepEqual(before.find((x) => x.name === "Sahyog Homes"), { name: "Sahyog Homes", projects: 2, city: "Pune" });
  const draft = await call("POST", "/api/admin/builders", { ...PAGE, active: false, agreed: false }, "admin1");
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  id = draft.body.data.id;
  assert.equal((await call("GET", "/api/public/india/builders/sahyog-homes")).status, 404, "hidden until allowed");
  assert.equal((await call("PUT", `/api/admin/builders/${id}`, { ...PAGE, agreed: false }, "admin1")).status, 400);
  assert.equal((await call("PUT", `/api/admin/builders/${id}`, PAGE, "admin1")).status, 200);
  assert.equal((await call("POST", "/api/admin/builders", PAGE, "admin1")).body.fields.slug, "Another builder page has this address.");
});

test("live projects appear by themselves; private notes stay private", async () => {
  const { data } = (await call("GET", "/api/public/india/builders/sahyog-homes")).body;
  assert.deepEqual(data.projects.map((p) => p.slug).sort(), ["p1", "p2", "p5"]);
  assert.deepEqual([data.phone, data.highlights], ["+919876543210", ["Own land", "Two offices"]]);
  for (const k of ["agreedNote", "userEmail", "id", "matchNames"]) assert.equal(k in data, false, k);
  assert.equal((await call("GET", "/api/public/india/properties/p2")).body.data.builderSlug, "sahyog-homes");
  assert.equal((await call("GET", "/api/public/india/properties/p3")).body.data.builderSlug, "");
  assert.deepEqual((await call("GET", "/api/public/india/builders")).body.data.map((b) => [b.slug, b.projects]), [["sahyog-homes", 3]]);
});

test("our property page shows the builder and keeps the enquiry for them", async () => {
  const p1 = (await call("GET", "/api/public/india/properties/p1")).body.data;
  assert.deepEqual([p1.listerName, p1.listedBy, p1.canCall], ["Sahyog Homes", "builder", true]);
  assert.notEqual((await call("GET", "/api/public/india/properties/p5")).body.data.listerName, "Sahyog Homes", "another member's listing keeps their name");
  const seen = await call("POST", "/api/public/india/properties/p1/contact", { channel: "call", name: "Asha", phone: "9844444444", consent: true });
  assert.deepEqual(seen.body.data, { name: "Sahyog Homes", phone: "+919876543210", whatsapp: "+919876543210" });
  assert.equal(db.prepare("SELECT builder_id FROM leads WHERE phone = '+919844444444'").get().builder_id, id);
});

test("the QR card opens the page, and an old address keeps working", async () => {
  const get = (u) => fetch(`${base}/api/public/india/builders/${u}`);
  const png = await get("sahyog-homes/qr.png?download=1");
  assert.equal(png.status, 200);
  assert.match(png.headers.get("content-disposition"), /sahyog-homes-qr-card\.png/);
  const { data, info } = await sharp(Buffer.from(await png.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data, "https://homiqueguide.com/builders/sahyog-homes?utm_source=qr");
  assert.equal((await get("sahyog-homes/qr-code.png")).headers.get("content-type"), "image/png");
  const pdf = await get("sahyog-homes/qr.pdf");
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  assert.equal((await get("nobody/qr.png")).status, 404);
  // The card of a listing opens everything its lister has, not that one home; a draft has none.
  const home = await fetch(`${base}/api/public/india/properties/p5/qr.png`);
  const px = await sharp(Buffer.from(await home.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(jsQR(new Uint8ClampedArray(px.data), px.info.width, px.info.height)?.data, "https://homiqueguide.com/listed-by/p5?utm_source=qr");
  assert.equal((await fetch(`${base}/api/public/india/properties/p4/qr.png`)).status, 404);
  await call("PUT", `/api/admin/builders/${id}`, { ...PAGE, slug: "sahyog-new" }, "admin1");
  assert.equal((await call("GET", "/api/public/india/builders/sahyog-homes")).body.data.slug, "sahyog-new");
  assert.equal((await call("POST", "/api/admin/builders", PAGE, "admin1")).body.fields.slug, "Another builder page has this address.", "a printed address is never given away");
  await call("PUT", `/api/admin/builders/${id}`, PAGE, "admin1");
  assert.equal((await call("GET", "/api/public/india/builders/sahyog-homes")).body.data.slug, "sahyog-homes");
});

test("an enquiry is kept for this builder, never given to brokers or another member", async () => {
  const ask = (x) => call("POST", "/api/public/india/callback", { builder: "sahyog-homes", name: "Ravi", phone: "9811111111", email: "r@test.dev", query: "2 BHK", consent: true, ...x });
  assert.equal((await ask({ consent: false })).status, 400);
  assert.equal((await ask({ builder: "nobody" })).status, 404);
  assert.equal((await ask({ project: "p1" })).status, 201);
  assert.equal((await ask({ project: "p1" })).body.duplicate, true);
  const lead = db.prepare("SELECT * FROM leads WHERE phone = '+919811111111'").get();
  assert.deepEqual([lead.source, lead.builder_id, lead.property_id], ["builder_page", id, "p1"]);
  assert.match(lead.message, /Builder: Sahyog Homes\nProject: Project p1\n2 BHK/);
  await ask({ phone: "9822222222", project: "p5" });
  const other = db.prepare("SELECT * FROM leads WHERE phone = '+919822222222'").get();
  assert.equal(other.property_id, null, "p5 belongs to another member");
  assert.match(other.message, /Project p5/);
  await call("PUT", `/api/admin/builders/${id}`, { ...PAGE, userEmail: "sahyog@test.dev" }, "admin1");
  await ask({ phone: "9833333333" });
  assert.equal(db.prepare("SELECT owner_user_id FROM leads WHERE phone = '+919833333333'").get().owner_user_id, "sahyog");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id = 'sahyog'").get().n, 1);
  assert.equal(ownPage("other").path, "/listed-by/p5");
  assert.deepEqual([ownPage("sahyog").type, ownPage("sahyog").slug, ownPage("sahyog").count], ["builders", "sahyog-homes", 3]);
  assert.equal((await call("GET", "/api/admin/builders", null, "admin1")).body.data.builders[0].enquiries, 4);
});

test("a scanned card shows everything the lister has live, even after that home is sold", async () => {
  const see = async (id) => { const r = await call("GET", `/api/public/india/listed-by/${id}`); return r.status === 200 ? r.body.data : r.status; };
  project("q1", "Any", { owner: "other" }); project("q2", "Any", { owner: "other" }); project("q3", "Any", { owner: "other", status: "Draft" });
  assert.deepEqual((await see("q2")).listings.map((p) => p.id).sort(), ["p5", "q1", "q2"]);
  assert.equal((await see("q2")).listings[0].id, "q2", "the scanned home comes first");
  assert.equal((await see("p1")).path, "/builders/sahyog-homes");
  assert.equal(await see("q3"), 404, "a draft was never public");
  assert.equal(await see("nobody"), 404);
  assert.ok(!(await see("p3")).listings.some((p) => ["p5", "q1"].includes(p.id)), "our own listings never mix with a member's");
  db.prepare("UPDATE properties SET approved_at = datetime('now'), status = 'Sold' WHERE id = 'q1'").run();
  assert.deepEqual((await see("q1")).listings.map((p) => p.id).sort(), ["p5", "q2"]);
  assert.ok(!/phone":"[+0-9]|email":"[^"]/.test(JSON.stringify(await see("q2"))), "no private contact details");
});
