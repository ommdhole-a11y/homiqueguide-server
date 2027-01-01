// Default passwords, seeding, article HTML, the contact form, paging and undo.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-safe-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test" });

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const { cleanHtml } = await import("../src/routes/blog.js");
const { emptyTrash } = await import("../src/lib/trash.js");
const { optimizeUploads } = await import("../src/optimizeUploads.js");
const bcrypt = (await import("bcryptjs")).default;

let server, base, token;
const call = async (method, url, body, as = token) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${as}` } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
before(async () => {
  const add = db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, 'Admin', ?, ?, 'admin')");
  add.run("a1", "admin@test.dev", bcrypt.hashSync("AdminPass1", 4));
  add.run("a2", "default@test.dev", bcrypt.hashSync("admin123", 4));
  server = createApp().listen(0);
  server.keepAliveTimeout = 120_000; // the seeding test blocks this process longer than the usual 5 seconds
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call("POST", "/api/auth/login", { email: "admin@test.dev", password: "AdminPass1" }, null)).body.token;
});
after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => resetRateLimits());

test("on the live server the default password only lets you choose a new one", async () => {
  process.env.NODE_ENV = "production";
  try {
    const r = await call("POST", "/api/auth/login", { email: "default@test.dev", password: "admin123" }, null);
    assert.equal(r.body.user.mustChangePassword, true);
    const t = r.body.token;
    const no = await call("GET", "/api/leads", undefined, t);
    assert.deepEqual([no.status, no.body.code], [403, "change_password"]);
    assert.equal((await call("GET", "/api/auth/me", undefined, t)).body.user.mustChangePassword, true);
    const ok = await call("POST", "/api/auth/password", { currentPassword: "admin123", newPassword: "MuchBetter2027" }, t);
    assert.equal(ok.status, 200);
    assert.equal((await call("GET", "/api/leads", undefined, ok.body.token)).status, 200);
  } finally {
    process.env.NODE_ENV = "test";
  }
});

test("seeding never empties the live database and makes no known password there", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-seed-"));
  const run = () => execFileSync(process.execPath, ["src/seed.js"], { env: { ...process.env, NODE_ENV: "production", DATA_DIR: dir, ADMIN_PASSWORD: "", ADMIN_EMAIL: "" }, encoding: "utf8", stdio: "pipe" });
  try {
    const out = run();
    assert.doesNotMatch(out, /admin123/);
    assert.match(out, /password: [\w-]{16}/);
    assert.throws(run, /live database/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("article HTML keeps formatting and drops everything that could run", () => {
  const bad = ["<svg/onload=alert(1)>", '<img src="x"onerror=alert(1)>', '<a href="java\nscript:alert(1)">a</a>', "<a href=javascript:alert(1)>a</a>", "<scr<script>ipt>alert(1)</script>", '<p style="background:url(javascript:1)" onclick=a()>x</p>', "<iframe src=//evil.test></iframe>", '<math><a xlink:href="javascript:1">x</a></math>'];
  for (const h of bad) assert.doesNotMatch(cleanHtml(h), /<svg|onerror|onload|onclick|href="java|javascript:|<script|<iframe|style=/i, h);
  const good = '<h2 id="a">Title</h2><p>One &amp; <strong>two</strong> <a href="/cities/pune">Pune</a></p><ul><li>x</li></ul><table><tbody><tr><td colspan="2">1</td></tr></tbody></table>';
  assert.equal(cleanHtml(good), good);
});

test("articles saved under the old rules are cleaned when read", async () => {
  const p = db.prepare("SELECT * FROM blog_posts WHERE status = 'published' LIMIT 1").get();
  db.prepare("UPDATE blog_posts SET content = '<p>Hi</p><img src=x onerror=alert(1)>' WHERE id = ?").run(p.id);
  const r = await call("GET", `/api/public/${p.region}/posts/${p.category}/${p.slug}`);
  assert.doesNotMatch(r.body.data.content, /onerror/);
  assert.match(r.body.data.content, /<p>Hi<\/p>/);
});

test("contact form: bad input gets a clear answer, never a crash or a stored mess", async () => {
  const good = { name: "Asha", email: "Asha@Test.dev ", phone: "020 7946 0958", subject: "Help", message: "Line 1\nLine 2" };
  const send = (x) => call("POST", "/api/public/UK/leads", { ...good, ...x }, null);
  for (const [x, field] of [[{ email: "nope" }, "email"], [{ name: { a: 1 } }, "name"], [{ name: "" }, "name"], [{ phone: "call me" }, "phone"], [{ email: ["a@b.co"] }, "email"]]) {
    const r = await send(x);
    assert.equal(r.status, 400, JSON.stringify(x));
    assert.ok(r.body.fields[field], field);
  }
  const ok = await send({ message: "x".repeat(300000), source: "property_enquiry" });
  assert.equal(ok.status, 201);
  const row = db.prepare("SELECT * FROM leads WHERE id = ?").get(ok.body.data.id);
  assert.deepEqual([row.email, row.phone, row.source, row.message.length], ["asha@test.dev", "020 7946 0958", "contact", 4000]);
  assert.equal(db.prepare("SELECT message FROM leads WHERE id = ?").get((await send({})).body.data.id).message, "Subject: Help\nLine 1\nLine 2");
  const before = db.prepare("SELECT COUNT(*) n FROM leads").get().n;
  assert.equal((await send({ website: "spam", message: "buy" })).status, 201);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM leads").get().n, before, "the hidden field catches bots");
});

test("leads come a page at a time, with counts that match the full list", async () => {
  db.prepare("DELETE FROM leads").run();
  const ins = db.prepare("INSERT INTO leads (id, name, email, phone, region, status, interest, source, assigned_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const sources = ["contact", "whatsapp_bot", "dealers", "packages_owner", "property_enquiry", "walk_in", "builder_page", "whatsapp"];
  for (let i = 0; i < 40; i++) ins.run(`l${i}`, i === 7 ? "100% Real_Name" : `Person ${i}`, `p${i}@test.dev`, `+9198110${10000 + i}`, i % 4 ? "India" : "UK", i % 3 ? "New" : "Closed", "buying", sources[i % 8], i % 5 ? null : "a1", `2026-12-${String(10 + (i % 20)).padStart(2, "0")} 10:00:00`);
  const old = (await call("GET", "/api/leads")).body.data;
  const get = async (q) => (await call("GET", `/api/leads?page=1&${q}`)).body;
  const all = await get("limit=15");
  assert.deepEqual([all.data.length, all.total, all.counts.all], [15, 40, 40]);
  for (const g of ["property", "whatsapp", "contact", "dealers", "packages", "other"]) {
    const want = old.filter((l) => l.group === g).length;
    assert.equal(all.counts[g], want, g);
    assert.equal((await get(`group=${g}`)).total, want, g);
  }
  const seen = new Set();
  for (const p of [1, 2, 3]) (await call("GET", `/api/leads?page=${p}&limit=15`)).body.data.forEach((l) => seen.add(l.id));
  assert.equal(seen.size, 40, "no lead is missed or repeated");
  assert.equal((await get("region=UK&status=New")).total, old.filter((l) => l.region === "UK" && l.status === "New").length);
  assert.equal((await get("assigned=none")).total, 32);
  assert.equal((await get("assigned=a1")).total, 8);
  assert.equal((await get(`q=${encodeURIComponent("100%")}`)).total, 1);
  assert.equal((await get(`q=${encodeURIComponent("real_name")}`)).total, 1);
  assert.equal((await get("from=2026-12-28T00:00:00Z")).total, old.filter((l) => l.createdAt >= "2026-12-28").length);
  assert.deepEqual([all.stats.total, all.stats.fresh, all.stats.unassigned], [40, old.filter((l) => l.status === "New").length, 32]);
  for (const u of ["users", "moderation", "verifications", "reports", "organizations"]) {
    const r = await call("GET", `/api/admin/${u}?page=1&limit=10`);
    assert.equal(r.status, 200, u);
    assert.ok(Array.isArray(r.body.data) && Number.isInteger(r.body.total), u);
    assert.equal((await call("GET", `/api/admin/${u}`)).status, 200, u);
  }
});

test("what staff delete can be brought back, except when its address is taken", async () => {
  const lead = db.prepare("SELECT id, name FROM leads LIMIT 1").get();
  db.prepare("INSERT INTO properties (id, title, region, slug, status, moderation_status) VALUES ('p1', 'Home', 'India', 'home', 'Active', 'approved')").run();
  const faq = (await call("POST", "/api/faqs", { question: "Is it free to list?", answer: "Yes.", category: "General", region: "India" })).body.data;
  const post = db.prepare("SELECT * FROM blog_posts LIMIT 1").get();
  for (const u of [`/api/leads/${lead.id}`, "/api/properties/p1", `/api/faqs/${faq.id}`, `/api/blog/${post.id}`]) {
    assert.ok((await call("DELETE", u)).status < 300, u);
    assert.equal((await call("DELETE", u)).status, 404, `${u} is gone`);
  }
  assert.equal((await call("GET", `/api/leads/${lead.id}`)).status, 404);
  const list = (await call("GET", "/api/admin/trash")).body;
  assert.equal(list.total, 4);
  const at = (kind) => list.data.find((x) => x.kind === kind);
  assert.equal(at("leads").title, lead.name);
  assert.equal(at("leads").deletedBy, "Admin");
  for (const k of ["leads", "properties", "faqs", "blog_posts"]) assert.equal((await call("POST", `/api/admin/trash/${at(k).id}/restore`)).status, 200, k);
  assert.equal((await call("GET", `/api/leads/${lead.id}`)).status, 200);
  assert.deepEqual(db.prepare("SELECT deleted_at, status, moderation_status FROM properties WHERE id = 'p1'").get(), { deleted_at: null, status: "Draft", moderation_status: "draft" });
  assert.deepEqual(db.prepare("SELECT * FROM blog_posts WHERE id = ?").get(post.id), post);
  assert.equal((await call("POST", `/api/admin/trash/${at("faqs").id}/restore`)).status, 404, "only once");

  await call("DELETE", `/api/blog/${post.id}`);
  db.prepare("INSERT INTO blog_posts (id, region, category, slug, title, published_at) VALUES ('new', ?, ?, ?, 'Newer', '2026-12-01')").run(post.region, post.category, post.slug);
  const again = (await call("GET", "/api/admin/trash")).body.data[0];
  assert.equal((await call("POST", `/api/admin/trash/${again.id}/restore`)).status, 409);
  assert.equal((await call("GET", "/api/admin/trash", undefined, null)).status, 401);
});

test("deleted banners keep their picture for 90 days", async () => {
  const pic = path.join(dataDir, "uploads", "oldbanner.webp");
  fs.writeFileSync(pic, "x");
  fs.utimesSync(pic, new Date(2020, 1), new Date(2020, 1));
  db.prepare("INSERT INTO banners (id, region, placement, image_url) VALUES ('b1', 'India', 'hero', '/uploads/oldbanner.webp')").run();
  assert.equal((await call("DELETE", "/api/banners/b1")).status, 200);
  await optimizeUploads();
  assert.ok(fs.existsSync(pic));
  db.prepare("UPDATE deleted_items SET deleted_at = datetime('now', '-91 days')").run();
  emptyTrash();
  await optimizeUploads();
  assert.ok(!fs.existsSync(pic));
});

test("sample contact details and questions never reach the UK and US sites", async () => {
  db.prepare("INSERT OR REPLACE INTO settings (region, site_name, email, phone, address) VALUES ('UK', 'UK', 'hello@homiqueguide.co.uk', '+44 20 7123 4567', '1 High Street')").run();
  const faq = db.prepare("INSERT INTO faqs (id, question, answer, category, region) VALUES (?, ?, ?, 'General', 'UK')");
  faq.run("sample", "Are rental agreements legally binding in the UK?", "Yes, Assured Shorthold Tenancy (AST) agreements are legally binding.");
  faq.run("real", "Are rental agreements legally binding in the UK?", "Our own answer.");
  const { data } = (await call("GET", "/api/public/uk/settings")).body;
  assert.deepEqual([data.email, data.phone, data.address], ["", "", "1 High Street"]);
  assert.deepEqual((await call("GET", "/api/public/uk/faqs")).body.data.map((f) => f.id), ["real"]);
});
