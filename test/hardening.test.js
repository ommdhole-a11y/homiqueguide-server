// Draft privacy, paging, password storage, repeated forms and API timings.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-hard-"));
process.env.DATA_DIR = dataDir;
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-checks-123456";
process.env.NODE_ENV = "test";

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const { percentile } = await import("../src/lib/metrics.js");
const bcrypt = (await import("bcryptjs")).default;

let server, base;
const call = async (method, url, body, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

before(async () => {
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('a1', 'Admin', 'admin@test.dev', ?, 'admin')").run(bcrypt.hashSync("AdminPass1", 4));
  const add = db.prepare("INSERT INTO properties (id, title, region, slug, status, cover_url, updated_at) VALUES (?, ?, 'India', ?, ?, 'x', ?)");
  for (let i = 1; i <= 5; i++) add.run(`p${i}`, `Home ${i}`, `home-${i}`, "Active", `2026-01-0${i} 00:00:00`);
  add.run("d1", "Secret draft", "secret-draft", "Draft", "2026-01-09 00:00:00");
  const pic = db.prepare("INSERT INTO property_media (id, property_id, kind, url, sort_order) VALUES (?, ?, 'image', ?, ?)");
  pic.run("m2", "p5", "/b.webp", 2); pic.run("m1", "p5", "/a.webp", 1); pic.run("m3", "p4", "/c.webp", 1);
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => resetRateLimits());

test("drafts never leave the public list, whatever the query", async () => {
  for (const q of ["", "?all=true", "?all=true&limit=100"]) {
    const r = await call("GET", `/api/public/India/properties${q}`);
    assert.equal(r.body.data.length, 5);
    assert.ok(r.body.data.every((p) => p.status === "Active"));
  }
});

test("pages follow each other, and each listing keeps its own photos in order", async () => {
  const one = (await call("GET", "/api/public/India/properties?limit=2")).body;
  const two = (await call("GET", "/api/public/India/properties?limit=2&page=2")).body;
  assert.deepEqual([one.total, one.page, one.limit], [5, 1, 2]);
  assert.deepEqual([...one.data, ...two.data].map((p) => p.id), ["p5", "p4", "p3", "p2"]);
  assert.deepEqual(one.data[0].images.map((i) => i.url), ["/a.webp", "/b.webp"]);
  assert.deepEqual(one.data[1].images.map((i) => i.url), ["/c.webp"]);
  assert.equal((await call("GET", "/api/public/India/properties?limit=abc&page=-3")).status, 200);
});

test("an old bcrypt password still works and becomes Argon2id at login", async () => {
  const login = (password) => call("POST", "/api/auth/login", { email: "admin@test.dev", password });
  const stored = () => db.prepare("SELECT password_hash h FROM users WHERE id = 'a1'").get().h;
  assert.equal((await login("wrong")).status, 401);
  assert.ok(stored().startsWith("$2"), "a wrong password changes nothing");
  assert.equal((await login("AdminPass1")).status, 200);
  assert.ok(stored().startsWith("$argon2id$"));
  assert.equal((await login("AdminPass1")).status, 200);
  assert.equal((await login("wrong")).status, 401);
});

test("a contact form sent twice is one lead, and a flood is stopped", async () => {
  const form = { name: "Asha", email: "asha@test.dev", phone: "9000000001", message: "Call me" };
  const a = await call("POST", "/api/public/India/leads", form);
  const b = await call("POST", "/api/public/India/leads", form);
  assert.equal(a.status, 201);
  assert.equal(a.body.data.id, b.body.data.id);
  const c = await call("POST", "/api/public/India/leads", { ...form, message: "Another question" });
  assert.notEqual(c.body.data.id, a.body.data.id);
  let last;
  for (let i = 0; i < 20; i++) last = await call("POST", "/api/public/India/leads", form);
  assert.equal(last.status, 429);
});

test("timings: percentiles, staff only, and no addresses in route names", async () => {
  assert.equal(percentile([5, 1, 4, 2, 3], 50), 3);
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95), 95);
  assert.equal(percentile([], 95), 0);
  assert.equal((await call("GET", "/api/admin/metrics")).status, 401);
  await call("GET", "/api/public/India/properties/home-1");
  const { token } = (await call("POST", "/api/auth/login", { email: "admin@test.dev", password: "AdminPass1" })).body;
  const m = (await call("GET", "/api/admin/metrics", undefined, { Authorization: `Bearer ${token}` })).body.data;
  assert.ok(m.requests > 5 && m.p95 >= m.p50);
  assert.ok(m.routes.some((r) => r.route === "GET /api/public/:region/properties/:slug" || r.route === "GET /api/public/India/properties/:slug" || r.route.endsWith("/:region/properties/:slug")));
  assert.ok(!JSON.stringify(m.routes).includes("home-1"));
});

test("staff change their own password; other sessions end", async () => {
  const bcrypt = (await import("bcryptjs")).default;
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('pwadmin', 'Staff', 'pw@test.dev', ?, 'admin')").run(bcrypt.hashSync("OldPass123", 4));
  const call = async (path, body, token) => {
    const r = await fetch(base + "/api/auth" + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  const login = (password) => call("/login", { email: "pw@test.dev", password });
  const one = (await login("OldPass123")).body.token;
  const two = (await login("OldPass123")).body.token;
  assert.equal((await call("/me", null, one)).status, 200, "still signed in after the hash upgrade");
  assert.equal((await call("/password", { currentPassword: "OldPass123", newPassword: "NewPass12345" })).status, 401);
  assert.ok((await call("/password", { currentPassword: "wrong", newPassword: "NewPass12345" }, one)).body.fields.currentPassword);
  assert.ok((await call("/password", { currentPassword: "OldPass123", newPassword: "short1" }, one)).body.fields.newPassword);
  const ok = await call("/password", { currentPassword: "OldPass123", newPassword: "NewPass12345" }, one);
  assert.equal(ok.status, 200);
  assert.equal((await call("/me", null, ok.body.token)).status, 200);
  assert.equal((await call("/me", null, two)).status, 401, "the other device is signed out");
  assert.equal((await login("OldPass123")).status, 401);
  assert.equal((await login("NewPass12345")).status, 200);
});
