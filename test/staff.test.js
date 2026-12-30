// Employees: only what was ticked opens, checked on every kind of route.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import jwt from "jsonwebtoken";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-staff-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", SMTP_HOST: "", CLOUDINARY_URL: "", MAIL_SYNC: "off" });
const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { SECTIONS } = await import("../src/lib/staff.js");

let server, base, admin;
const realLog = console.log;
const as = (token) => async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
async function employee(access, mail) {
  const email = `e${Math.random().toString(36).slice(2)}@site.in`;
  const p = (await admin("POST", "/api/admin/staff", { name: "Asha", title: "Editor", email, access, mail })).body.data;
  assert.equal((await as("")("POST", "/api/auth/setup", { token: p.invite.devLink.split("#")[1], password: "long-enough-1" })).status, 200);
  const login = (await as("")("POST", "/api/auth/login", { email: p.code.toLowerCase(), password: "long-enough-1" })).body;
  return { ...p, login, call: as(login.token) };
}
before(async () => {
  console.log = () => {};
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('a1', 'Admin', 'admin@site.in', 'x', 'admin')").run();
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = as(jwt.sign({ sub: "a1" }, process.env.JWT_SECRET));
});
after(() => { console.log = realLog; server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const GETS = { dashboard: "/api/dashboard/stats", properties: "/api/admin/listings", leads: "/api/leads", banners: "/api/banners", blog: "/api/blog", news: "/api/news", faqs: "/api/faqs", seo: "/api/seo-pages", settings: "/api/settings", moderation: "/api/admin/moderation", members: "/api/admin/users", verifications: "/api/admin/verifications", reports: "/api/admin/reports", flagged: "/api/admin/flagged-users", rera: "/api/admin/rera", builders: "/api/admin/builders", whatsapp: "/api/admin/whatsapp", prices: "/api/admin/plans", packages: "/api/admin/orders", rates: "/api/admin/config/bank_rates", storage: "/api/admin/storage", usage: "/api/admin/usage" };

test("each section opens its own page and no other", async () => {
  assert.deepEqual(Object.keys(GETS).sort(), SECTIONS.map((s) => s.key).sort());
  const e = await employee({ faqs: "view" });
  for (const key of Object.keys(GETS)) {
    await admin("PUT", `/api/admin/staff/${e.id}`, { name: "Asha", access: { [key]: "view" } });
    for (const [other, url] of Object.entries(GETS)) {
      const ok = other === key || (key === "packages" && other === "prices"); // orders show package names
      assert.equal((await e.call("GET", url)).status, ok ? 200 : 403, `${key} -> ${url}`);
    }
  }
  for (const u of ["/api/admin/staff", "/api/admin/audit", "/api/admin/mail/log", "/api/admin/config/commerce", "/api/admin/unknown"]) assert.equal((await e.call("GET", u)).status, 403, u);
});

test("look, change and delete are three steps", async () => {
  const e = await employee({ faqs: "view" });
  const faq = { question: "Q", answer: "A", region: "India", category: "General" };
  assert.equal((await e.call("POST", "/api/faqs", faq)).status, 403);
  await admin("PUT", `/api/admin/staff/${e.id}`, { name: "Asha", access: { faqs: "edit" } });
  const made = await e.call("POST", "/api/faqs", faq);
  assert.ok([200, 201].includes(made.status), JSON.stringify(made.body));
  const id = (made.body.data || made.body).id;
  assert.equal((await e.call("DELETE", `/api/faqs/${id}`)).status, 403);
  assert.equal((await e.call("DELETE", `/API/Faqs/${id}/`)).status, 403);
  await admin("PUT", `/api/admin/staff/${e.id}`, { name: "Asha", access: { faqs: "full" } });
  assert.equal((await e.call("DELETE", `/api/faqs/${id}`)).status, 200);
  const did = (await admin("GET", `/api/admin/staff/${e.id}/activity`)).body.data;
  assert.deepEqual(did.filter((a) => a.action === "employee.change").map((a) => [a.section, a.did]), [["FAQs", "deleted"], ["FAQs", "added or acted"]]);
});

test("money settings, staff and uploads stay closed", async () => {
  const e = await employee({ packages: "full", prices: "full", blog: "edit", members: "full", rates: "full", dashboard: "view" });
  assert.equal((await e.call("GET", "/api/admin/config/commerce")).status, 200);
  assert.equal((await e.call("PUT", "/api/admin/config/commerce", { value: {} })).status, 403);
  assert.equal((await e.call("PUT", "/api/admin/config/wa_auto", { value: {} })).status, 403);
  assert.equal((await e.call("POST", "/api/admin/staff", { name: "New", email: "n@site.in", access: { blog: "full" } })).status, 403);
  assert.equal((await e.call("PUT", `/api/admin/staff/${e.id}`, { name: "Asha", access: { leads: "full" } })).status, 403);
  assert.equal((await e.call("PATCH", "/api/admin/users/a1", { status: "suspended" })).status, 404, "an admin is not a member");
  assert.equal((await e.call("POST", "/api/uploads?scope=blog")).status, 400, "allowed, but no file");
  for (const s of ["properties", "document", "banners", "odd"]) assert.equal((await e.call("POST", `/api/uploads?scope=${s}`)).status, 403, s);
  db.prepare("INSERT INTO leads (id, name, email, phone, region, status, date) VALUES ('l1', 'Buyer', 'b@x.in', '9', 'India', 'New', '2026-12-30')").run();
  assert.deepEqual((await e.call("GET", "/api/dashboard/stats")).body.data.recentLeads, []);
  assert.deepEqual(Object.keys((await e.call("GET", "/api/admin/overview")).body.data).sort(), ["pendingPayments", "unreadMail"]);
  assert.ok((await admin("GET", "/api/admin/overview")).body.data.users >= 0);
});

test("ID, access on login, switch off, form checks", async () => {
  const e = await employee({ blog: "edit" }, { read: ["support"] });
  assert.match(e.code, /^HQ\d{3}$/);
  assert.deepEqual([e.login.user.access, e.login.user.mail], [{ blog: "edit" }, true]);
  assert.equal((await e.call("GET", "/api/admin/mail")).status, 200);
  assert.equal((await admin("POST", "/api/admin/staff", { name: "A", email: "x", access: { nope: "full", blog: "root" } })).body.fields.access, "Tick at least one section.");
  await admin("POST", `/api/admin/staff/${e.id}/active`, { active: false });
  assert.equal((await e.call("GET", "/api/blog")).status, 401);
  assert.equal((await as("")("POST", "/api/auth/login", { email: e.code, password: "long-enough-1" })).status, 401);
  assert.equal((await admin("POST", `/api/admin/staff/${e.id}/invite`)).status, 409);
});
