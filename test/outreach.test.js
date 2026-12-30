// The mail schedule: one mail per company, inside the daily limits, and
// answers, "No" and returned mails are understood.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import jwt from "jsonwebtoken";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-outreach-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", SMTP_HOST: "", CLOUDINARY_URL: "" });
const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const nodemailer = (await import("nodemailer")).default;
const o = await import("../src/lib/outreach.js");

const MIN = 60_000;
const NOON = Date.parse("2027-01-06T06:30:00Z"); // 12:00 in India
let server, base, admin;
const realLog = console.log;
const as = (token) => async (method, url, body) => {
  const r = await fetch(base + "/api/admin/outreach" + url, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const co = (n, more = {}) => ({ company: `Firm ${n}`, email: `info@firm${n}.in`, city: "Pune", ...more });
const status = (email) => db.prepare("SELECT status FROM outreach_contacts WHERE email = ?").get(email)?.status;
let uid = 0;
const mailIn = (from, text, subject = "Re: listing") => db.prepare("INSERT INTO mail_messages (id, box, direction, thread, message_id, from_email, subject, body_text, created_at) VALUES (?, 'contact', 'in', 'x', ?, ?, ?, ?, ?)").run(`m${++uid}`, `<${uid}@t>`, from, subject, text, new Date().toISOString());

before(async () => {
  console.log = () => {};
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('a1', 'Admin', 'admin@site.in', 'x', 'admin'), ('s1', 'Staff', 'staff@site.in', 'x', 'mail_staff'), ('m1', 'Member', 'member@site.in', 'x', 'member')").run();
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = as(jwt.sign({ sub: "a1" }, process.env.JWT_SECRET));
});
after(() => { console.log = realLog; server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { db.exec("DELETE FROM outreach_contacts; DELETE FROM mail_log; DELETE FROM app_config WHERE key = 'outreach'"); o.saveSettings({ on: true, mailCursor: uid }); });

test("only admins may open it", async () => {
  for (const t of [null, jwt.sign({ sub: "s1" }, process.env.JWT_SECRET), jwt.sign({ sub: "m1" }, process.env.JWT_SECRET)]) assert.ok([401, 403].includes((await as(t)("GET", "/")).status));
  assert.equal((await admin("GET", "/")).status, 200);
});

test("companies are added once, with the state worked out", async () => {
  const r = await admin("POST", "/contacts", { rows: [co(1), co(1, { email: "INFO@firm1.in" }), co(2, { email: "nope" }), co(3, { city: "" }), co(4, { city: "Nowhereville" }), co(5, { city: "Nowhereville", state: "Kerala", kind: "Channel partner" })] });
  assert.deepEqual([r.body.data.added, r.body.data.already, r.body.data.wrongCount], [2, 1, 3]);
  assert.deepEqual(db.prepare("SELECT state, kind FROM outreach_contacts ORDER BY id").all(), [{ state: "Maharashtra", kind: "builder" }, { state: "Kerala", kind: "broker" }]);
});

test("one mail at a time, spread out, never twice, inside the hours", async () => {
  o.addContacts([co(1), co(2)]);
  assert.equal(await o.runOutreach(Date.parse("2027-01-06T02:00:00Z")), null, "7:30 AM");
  assert.ok((await o.runOutreach(NOON)).ok);
  assert.equal(await o.runOutreach(NOON + MIN), null, "too soon");
  assert.ok((await o.runOutreach(NOON + 11 * MIN)).ok);
  assert.equal(await o.runOutreach(NOON + 30 * MIN), null, "list is done");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM mail_log").get().n, 2);
  assert.equal(o.addContacts([co(1)]).already, 1);
});

test("off means off, and limits hold", async () => {
  o.addContacts([co(1), co(2), co(3), co(4)]);
  o.saveSettings({ on: false });
  assert.equal(await o.runOutreach(NOON), null);
  o.saveSettings({ on: true, perDay: 2 });
  await o.runOutreach(NOON - 12 * 60 * MIN + 0); // midnight: nothing
  await o.runOutreach(NOON - 120 * MIN);
  await o.runOutreach(NOON + 200 * MIN);
  assert.match(o.waitingFor(NOON + 201 * MIN), /Today's 2 mails/);
  assert.equal(o.waitingFor(NOON + 23 * 60 * MIN), "", "a place is free a day after the first mail");
  o.saveSettings({ perDay: 60 });
  const add = db.prepare("INSERT INTO mail_log (to_email, subject, status, created_at) VALUES ('x@y.in', 'Code', 'sent', '2027-01-06 05:00:00')");
  for (let i = 0; i < 95; i++) add.run();
  assert.match(o.waitingFor(NOON + 250 * MIN), /close to its daily limit/);
});

test("states go in the chosen order and can be paused", async () => {
  o.addContacts([co(1, { city: "Kochi", state: "Kerala" }), co(2), co(3, { city: "Indore", state: "Madhya Pradesh" })]);
  o.saveSettings({ order: ["Maharashtra", "Madhya Pradesh"], paused: ["Maharashtra"] });
  await o.runOutreach(NOON);
  assert.deepEqual([1, 2, 3].map((n) => status(`info@firm${n}.in`)), ["queued", "queued", "sent"]);
  const d = (await admin("GET", "/")).body.data;
  assert.deepEqual(d.states.map((s) => s.state), ["Maharashtra", "Madhya Pradesh", "Kerala"]);
  assert.equal(d.states[0].startsInDays, null);
});

test("No, answers and returned mails", async () => {
  const sentAt = new Date(NOON).toISOString();
  o.addContacts([1, 2, 3, 4, 5, 6, 11].map((n) => co(n, { sentAt })));
  o.addContacts([co(7, { email: "sales@firm1.in" }), co(8, { email: "akash.homes@gmail.com", sentAt }), co(9, { email: "other.homes@gmail.com" })]);
  mailIn("info@firm1.in", "No\n\nOn Tue, HomiqueGuide wrote:\n> Dear team");
  mailIn("ravi@firm2.in", "Please find our brochure.\n\n> reply \"No\" and we will not write again");
  mailIn("MAILER-DAEMON@mailchannels.net", "could not be delivered\n\n<info@firm3.in>: host mx said: 550 no such user", "Undelivered Mail Returned to Sender");
  mailIn("mailer-daemon@bounce.mail.hostinger.com", "The message was received\nfrom contact@homiqueguide.com and addressed to info@firm11.in.\nResponse: 554 <info@firm11.in>: Relay access denied", "Returned mail");
  mailIn("info@firm4.in", "No problem, we will send the details.");
  mailIn("info@firm5.in", "I am away until Monday", "Automatic reply: Send us your Pune projects");
  mailIn("akash.homes@gmail.com", "not interested");
  mailIn("stranger@firm-other.in", "No");
  mailIn("MAILER-DAEMON@mailchannels.net", "still trying\n<info@firm6.in>: delayed", "Delayed Mail (still being retried)");
  o.readAnswers();
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => status(`info@firm${n}.in`)), ["stopped", "replied", "bounced", "replied", "sent", "sent"]);
  assert.equal(status("info@firm11.in"), "bounced", "the other kind of returned mail");
  assert.equal(status("sales@firm1.in"), "stopped", "the whole company is left alone");
  assert.deepEqual([status("akash.homes@gmail.com"), status("other.homes@gmail.com")], ["stopped", "queued"], "not everybody at Gmail");
  o.addContacts([co(10, { email: "new@firm1.in" })]);
  assert.equal(status("new@firm1.in"), "stopped");
});

test("many returned mails switch it off once, and it can go on", async () => {
  o.addContacts(Array.from({ length: 12 }, (_, i) => co(i, { sentAt: new Date(NOON - 600 * MIN).toISOString() })));
  o.addContacts([co(50)]);
  db.exec("UPDATE outreach_contacts SET status = 'bounced' WHERE id IN (SELECT id FROM outreach_contacts WHERE status = 'sent' LIMIT 6)");
  assert.equal(await o.runOutreach(NOON), null);
  assert.match(o.settings().problem, /6 of the last 12/);
  assert.equal(o.settings().on, false);
  await admin("PUT", "/settings", { on: true });
  assert.ok((await o.runOutreach(NOON)).ok);
  o.addContacts([co(51), co(52)]);
  o.saveSettings({ bouncesSeen: 7 });
  assert.ok((await o.runOutreach(NOON + 30 * MIN)).ok, "fewer than before is no reason to stop");
  o.saveSettings({ bouncesSeen: 5 });
  assert.equal(await o.runOutreach(NOON + 60 * MIN), null, "more than before is");
});

test("a mail server problem keeps the company in line; a refused address does not", async () => {
  Object.assign(process.env, { SMTP_HOST: "smtp.test", MAIL_FROM: "x <x@y.in>", SMTP_USER: "u", SMTP_PASS: "p" });
  const real = nodemailer.createTransport;
  const yes = async () => true;
  let error = null, seen = null;
  nodemailer.createTransport = () => ({ sendMail: async (m) => { seen = m; if (error) throw error; } });
  const err = console.error; console.error = () => {};
  try {
    o.addContacts([1, 2, 3].map((n) => co(n, { email: `sales${n}@gmail.com` })));
    error = Object.assign(new Error("no route"), { code: "ESOCKET" });
    await o.runOutreach(NOON, yes);
    assert.equal(status("sales1@gmail.com"), "queued");
    error = Object.assign(new Error("550 no such user"), { code: "EENVELOPE", responseCode: 550 });
    await o.runOutreach(NOON + MIN, yes);
    assert.equal(status("sales1@gmail.com"), "failed");
    error = null;
    await o.runOutreach(NOON + 30 * MIN, yes);
    assert.equal(status("sales2@gmail.com"), "sent");
    assert.match(seen.from, /contact@homiqueguide\.com/);
    assert.match(seen.text, /Dear Firm 2 team[\s\S]*reply "No"/);
    error = Object.assign(new Error("451 daily limit exceeded"), { responseCode: 451 });
    await o.runOutreach(NOON + 60 * MIN, yes);
    assert.deepEqual([status("sales3@gmail.com"), o.settings().on], ["queued", false]);
    o.saveSettings({ on: true });
    seen = null;
    await o.runOutreach(NOON + 90 * MIN, async () => false);
    assert.deepEqual([status("sales3@gmail.com"), seen], ["failed", null], "a closed address gets no mail");
  } finally { nodemailer.createTransport = real; console.error = err; process.env.SMTP_HOST = ""; }
});

test("the text: names, broker words, safe HTML, the way out stays", async () => {
  const m = o.compose({ company: "A <b>& Co", city: "Pune", kind: "broker" });
  assert.equal(m.subject, "Send us your Pune properties, we will list them free");
  assert.doesNotMatch(m.html, /<b>/);
  assert.match(m.html, /href="https:\/\/homiqueguide\.com\/post-property"/);
  assert.doesNotMatch(m.text + m.subject, /\{/);
  assert.equal((await admin("PUT", "/settings", { body: "Hello {name}, this is a long enough text for the mail." })).status, 400);
  assert.equal((await admin("PUT", "/settings", { perDay: 200 })).status, 400);
  assert.equal((await admin("PUT", "/settings", { fromHour: 18, toHour: 10 })).status, 400);
  assert.equal((await admin("PUT", "/settings", { body: "Hello {company}, this is a long enough text for the mail." })).status, 200);
  assert.ok(o.compose({ company: "X", city: "Pune", kind: "builder" }).text.endsWith(o.FOOTER));
  assert.equal((await admin("POST", "/test", { to: "me@gmailtest.in" })).status, 200);
});

test("stopping and putting back a company", async () => {
  o.addContacts([co(1), co(2, { sentAt: new Date().toISOString() })]);
  const [a, b] = db.prepare("SELECT id FROM outreach_contacts ORDER BY id").all().map((x) => x.id);
  assert.equal((await admin("PATCH", `/contacts/${a}`, { status: "stopped" })).status, 200);
  assert.equal((await admin("PATCH", `/contacts/${a}`, { status: "queued" })).status, 200);
  await admin("PATCH", `/contacts/${b}`, { status: "stopped" });
  assert.equal((await admin("PATCH", `/contacts/${b}`, { status: "queued" })).status, 409, "already written to");
  assert.equal((await admin("GET", "/contacts?q=firm%201&state=Maharashtra")).body.data.total, 1);
});

test("asking a mail server if an address is open", async () => {
  const net = (await import("net")).default;
  const { addressExists } = await import("../src/lib/addressExists.js");
  let answer = "250 ok";
  const smtp = net.createServer((c) => { c.on("error", () => {}); c.write("220 hi\r\n"); c.on("data", (d) => c.write(/^EHLO/.test(d) ? "250-hi\r\n250 SIZE\r\n" : /^RCPT/.test(d) ? `${answer}\r\n` : "250 ok\r\n")); }).listen(0);
  await new Promise((r) => smtp.once("listening", r));
  const resolver = { resolveMx: async () => [{ exchange: "mx.test", priority: 1 }], resolve4: async () => ["127.0.0.1"] };
  const ask = (more = {}) => addressExists("info@firm.in", { port: smtp.address().port, resolver, timeoutMs: 1500, ...more });
  assert.equal(await ask(), true);
  for (const no of ["550-5.1.1 The email account does not exist.\r\n550 5.1.1 gsmtp", "550 no mailbox by that name is currently available", "554 5.7.1 <a@b.in>: Relay access denied"]) { answer = no; assert.equal(await ask(), false, no); }
  for (const maybe of ["550 5.7.1 blocked for spam", "451 try later"]) { answer = maybe; assert.equal(await ask(), true, maybe); }
  const missing = () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); };
  assert.equal(await ask({ resolver: { ...resolver, resolveMx: missing } }), false);
  assert.equal(await ask({ resolver: { ...resolver, resolve4: missing } }), false);
  assert.equal(await ask({ port: 1 }), true, "cannot be reached: not a no");
  smtp.close();
});
