// Enquiries are kept for 24 months after the last thing that happened to them.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-old-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", SMTP_HOST: "", CLOUDINARY_URL: "" });
const { default: db } = await import("../src/db.js");
const { default: jwt } = await import("jsonwebtoken");
const { createApp } = await import("../src/app.js");
const { clearOldLeads } = await import("../src/lib/oldLeads.js");

const ago = (t) => db.prepare("SELECT datetime('now', ?) AS d").get(t).d;
const OLD = "-25 months";
let server;
function lead(id, { at = OLD, region = "UK", ...more } = {}) {
  const row = { id, name: `Person ${id}`, email: `${id}@site.in`, phone: `+44${id}`, message: "secret words", region, created_at: ago(at), updated_at: null, ...more };
  db.prepare(`INSERT INTO leads (${Object.keys(row)}) VALUES (${Object.keys(row).map((k) => `@${k}`)})`).run(row);
}
const note = (id, at) => db.prepare("INSERT INTO lead_activities (lead_id, kind, body, created_at) VALUES (?, 'note', 'secret words', ?)").run(id, ago(at));
const left = () => db.prepare("SELECT id FROM leads ORDER BY id").all().map((r) => r.id);
const empty = () => db.exec("DELETE FROM bookings; DELETE FROM leads; DELETE FROM deleted_items; DELETE FROM notifications; DELETE FROM audit_logs;");

before(async () => {
  db.exec(`INSERT INTO users (id, name, email, password_hash, role) VALUES ('a1', 'Admin', 'a@site.in', '', 'admin')`);
  server = createApp().listen(0);
  await new Promise((ok) => server.once("listening", ok));
});
after(() => { server.closeAllConnections(); server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test("old enquiries go on all three sites, with everything attached; newer ones stay", () => {
  for (const r of ["UK", "US", "India"]) lead(`old-${r}`, { region: r });
  lead("just-under", { at: "-24 months", created_at: db.prepare("SELECT datetime('now','-24 months','+1 day') d").get().d });
  lead("new", { at: "-1 day" });
  note("old-UK", OLD);
  db.prepare("INSERT INTO site_visits (id, lead_id, scheduled_at, updated_at) VALUES ('v1', 'old-UK', ?, ?)").run(ago(OLD), ago(OLD));
  db.prepare("INSERT INTO follow_ups (id, lead_id, due_at, created_at) VALUES ('f1', 'old-UK', ?, ?)").run(ago(OLD), ago(OLD));
  for (const id of ["old-UK", "new"]) db.prepare("INSERT INTO notifications (user_id, kind, title, link) VALUES ('a1', 'lead_new', ?, ?)").run(`New enquiry from Person ${id}`, `/leads/${id}`);
  assert.deepEqual(clearOldLeads(), { deleted: 3, cleared: 0 });
  assert.deepEqual(left(), ["just-under", "new"]);
  for (const t of ["lead_activities", "site_visits", "follow_ups"]) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0, t);
  assert.deepEqual(db.prepare("SELECT link FROM notifications").all(), [{ link: "/leads/new" }]);
  const log = db.prepare("SELECT * FROM audit_logs WHERE action = 'leads.old_cleared'").all();
  assert.equal(log.length, 1);
  assert.doesNotMatch(JSON.stringify(log), /Person|secret/);
  assert.deepEqual(clearOldLeads(), { deleted: 0, cleared: 0 });
  empty();
});

test("anything that happened in the last 24 months keeps it, and so does a planned visit or follow-up", () => {
  for (const id of ["note", "touched", "visit", "follow", "idle"]) lead(id);
  note("note", "-2 months");
  db.prepare("UPDATE leads SET updated_at = ? WHERE id = 'touched'").run(ago("-2 months"));
  const soon = new Date(Date.now() + 9 * 864e5).toISOString(); // the app writes these dates with a T and a Z
  db.prepare("INSERT INTO site_visits (id, lead_id, scheduled_at, updated_at) VALUES ('v1', 'visit', ?, ?)").run(soon, ago(OLD));
  db.prepare("INSERT INTO follow_ups (id, lead_id, due_at, created_at) VALUES ('f1', 'follow', ?, ?)").run(soon, ago(OLD));
  assert.deepEqual(clearOldLeads(), { deleted: 1, cleared: 0 });
  assert.deepEqual(left(), ["follow", "note", "touched", "visit"]);
  empty();
});

test("a changed status in the admin panel counts as activity", async () => {
  lead("worked");
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/leads/worked`, { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt.sign({ sub: "a1" }, process.env.JWT_SECRET)}` }, body: '{"status":"Contacted"}' });
  assert.equal(r.status, 200);
  assert.deepEqual(clearOldLeads(), { deleted: 0, cleared: 0 });
  empty();
});

test("with a deal, booking or package the accounts stay and the person's details go", () => {
  const id = db.prepare("SELECT id FROM users WHERE id = 'a1'").get().id;
  for (const x of ["deal", "booking", "package"]) { lead(x, { region: "India" }); note(x, OLD); }
  db.prepare("INSERT INTO deals (id, lead_id, deal_value, brokerage, created_at) VALUES ('d1', 'deal', 5000000, 50000, ?)").run(ago(OLD));
  db.pragma("foreign_keys = OFF"); // the project and package around these do not matter here
  db.prepare("INSERT INTO bookings (id, project_id, lead_id, buyer_name, amount, created_at) VALUES ('b1', 'p', 'booking', 'Buyer', 900, ?)").run(ago(OLD));
  db.prepare("INSERT INTO lead_allocations (lead_id, subscription_id, user_id, created_at) VALUES ('package', 's', ?, ?)").run(id, ago(OLD));
  db.pragma("foreign_keys = ON");
  assert.deepEqual(clearOldLeads(), { deleted: 0, cleared: 3 });
  assert.equal(db.prepare("SELECT brokerage FROM deals").get().brokerage, 50000);
  assert.deepEqual(db.prepare("SELECT lead_id, buyer_name, amount FROM bookings").get(), { lead_id: "booking", buyer_name: "Buyer", amount: 900 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lead_allocations").get().n, 1);
  const rest = JSON.stringify([db.prepare("SELECT * FROM leads").all(), db.prepare("SELECT * FROM lead_activities").all()]);
  assert.doesNotMatch(rest, /Person|secret|@site|\+44/);
  assert.deepEqual(clearOldLeads(), { deleted: 0, cleared: 0 }, "done once");
  empty();
});

test("enquiries already deleted by a broker or in the admin bin are cleared too", () => {
  lead("by-broker", { deleted_at: ago("-20 months") });
  lead("in-bin", { deleted_at: ago("-1 day") });
  db.prepare("INSERT INTO deleted_items (kind, item_id, title, region, row) VALUES ('leads', 'in-bin', '', 'UK', '')").run();
  assert.deepEqual(clearOldLeads(), { deleted: 2, cleared: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM deleted_items").get().n, 0);
  empty();
});
