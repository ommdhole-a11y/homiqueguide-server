// Company mail in the admin panel: filing, access, answers, the list of sent
// mails, and storage figures.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import jwt from "jsonwebtoken";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-mail-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", SMTP_HOST: "", CLOUDINARY_URL: "" });
const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const box = await import("../src/lib/mailbox.js");
const { sendOtpEmail } = await import("../src/services/email.js");

// A mailbox that lives in this array.
const inbox = [];
let validity = 7n, down = false;
const eml = (h, body = "Hello there", type = "text/plain") => Buffer.from(Object.entries(h).map(([k, v]) => `${k}: ${v}`).join("\r\n") + `\r\nContent-Type: ${type}\r\nMIME-Version: 1.0\r\n\r\n${body}`);
const put = (uid, source, flags = []) => inbox.push({ uid, source, size: source.length, flags: new Set(flags), internalDate: new Date(1798000000000 + uid * 1000) });
box.useMailClient(() => ({
  connect: async () => { if (down) throw new Error("no line"); }, logout: async () => {}, getMailboxLock: async () => ({ release() {} }),
  get mailbox() { return { uidValidity: validity, exists: inbox.length }; },
  // Like the real thing, "n:*" always gives back the newest mail.
  async *fetch(range) { const from = Number(range.split(":")[0]); const hit = inbox.filter((m) => m.uid >= from); yield* hit.length ? hit : inbox.slice(-1); },
  fetchOne: async (uid) => inbox.find((m) => m.uid === Number(uid)),
}));

let server, base, admin;
const realLog = console.log;
const as = (token) => async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { /* a file */ }
  return { status: r.status, body: j, text: t, headers: r.headers };
};
before(async () => {
  console.log = () => {};
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('a1', 'Admin', 'admin@site.in', 'x', 'admin')").run();
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = as(jwt.sign({ sub: "a1" }, process.env.JWT_SECRET));
});
after(() => { console.log = realLog; server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test("each mail is filed once, under the address it was sent to", async () => {
  put(1, eml({ From: "Ravi <ravi@buyer.in>", To: "Support <support@homiqueguide.com>", Subject: "Login problem", "Message-ID": "<1@buyer.in>" }));
  put(2, eml({ From: "x@y.in", To: "contact@homiqueguide.com", Cc: "SALES@homiqueguide.com", Subject: "Ad", "Message-ID": "<2@y.in>" }), ["\\Seen"]);
  put(3, eml({ From: "x@y.in", To: "nosupport@homiqueguide.com.evil.in", "Delivered-To": "contact@homiqueguide.com", Subject: "Odd", "Message-ID": "<3@y.in>" }));
  put(4, eml({ From: "x@y.in", To: "other@y.in", "Delivered-To": "billing@homiqueguide.com", Subject: "Bill", "Message-ID": "<4@y.in>" }));
  assert.deepEqual(await box.syncMail(), { added: 4 });
  assert.deepEqual(await box.syncMail(), { added: 0 });
  assert.deepEqual(db.prepare("SELECT box, read_at IS NOT NULL r FROM mail_messages ORDER BY uid").all().map((m) => [m.box, m.r]), [["support", 0], ["sales", 1], ["contact", 0], ["billing", 0]]);
  validity = 8n; // the mailbox was rebuilt: same mails again, not twice here
  assert.deepEqual(await box.syncMail(), { added: 0 });
  down = true;
  assert.ok((await box.syncMail()).error);
  assert.ok((await admin("GET", "/api/admin/mail")).body.data.sync.error);
  down = false;
  put(5, eml({ From: "Ravi <ravi@buyer.in>", To: "support@homiqueguide.com", Subject: "Re: Login problem", "Message-ID": "<5@buyer.in>", "In-Reply-To": "<1@buyer.in>" }, "Still not working"));
  assert.deepEqual(await box.syncMail(), { added: 1 }, "goes on after a failure");
  assert.equal(new Set(db.prepare("SELECT thread FROM mail_messages WHERE box = 'support'").all().map((x) => x.thread)).size, 1);
});

test("mail text is made safe", () => {
  const r = box.cleanHtml(`<style>b{}</style><meta http-equiv="refresh" content="0;url=http://e.vil"><script>alert(1)</script><p onclick="x()" style="color:red;background:url(http://e.vil/a)">Hi <a href="javascript:x()">a</a><a href="https://ok.in">b</a><img src="http://e.vil/p.gif"></p><form action="/x"><input></form><iframe src="x"></iframe>`);
  assert.equal(r.hidden, 1);
  assert.doesNotMatch(r.html, /script|e\.vil|onclick|meta|form|input|iframe|img|url\(/i);
  assert.match(r.html, /https:\/\/ok\.in/);
});

test("reading, search, done, move", async () => {
  const l = (await admin("GET", "/api/admin/mail?box=support")).body.data;
  assert.equal(l.total, 2);
  assert.equal(l.boxes.find((b) => b.key === "support").unread, 2);
  const m = (await admin("GET", `/api/admin/mail/m/${l.items[1].id}`)).body.data;
  assert.equal(m.thread.length, 2);
  assert.equal((await admin("GET", "/api/admin/mail/unread")).body.data.unread, 3);
  assert.equal((await admin("GET", "/api/admin/overview")).body.data.unreadMail, 3);
  assert.equal((await admin("GET", "/api/admin/mail?q=login")).body.data.total, 2);
  assert.equal((await admin("GET", "/api/admin/mail?q=%25")).body.data.total, 0, "% is a normal letter");
  await admin("PATCH", `/api/admin/mail/m/${m.id}`, { done: true, box: "help" });
  assert.equal((await admin("GET", "/api/admin/mail?box=help&view=done")).body.data.total, 1);
  await admin("PATCH", `/api/admin/mail/m/${m.id}`, { done: false, box: "support" });
});

test("a person sees and answers only the addresses given", async () => {
  const bad = await admin("POST", "/api/admin/mail/staff", { name: "Asha", email: "admin@site.in", read: ["support"] });
  assert.equal(bad.status, 409);
  const p = (await admin("POST", "/api/admin/mail/staff", { name: "Asha", email: "asha@site.in", read: ["support", "sales", "nope"], reply: ["support", "billing"] })).body.data;
  assert.deepEqual([p.read, p.reply, p.ready], [["support", "sales"], ["support"], false]);
  const token = p.invite.devLink.split("#")[1];
  const none = as("");
  assert.equal((await as(token)("GET", "/api/admin/mail")).status, 401, "the link is not a login");
  assert.equal((await none("POST", "/api/auth/setup", { token, password: "short1" })).status, 400);
  assert.equal((await none("POST", "/api/auth/setup", { token, password: "long-enough-1" })).status, 200);
  assert.equal((await none("POST", "/api/auth/setup", { token, password: "long-enough-2" })).status, 400, "works once");
  const login = await none("POST", "/api/auth/login", { email: "asha@site.in", password: "long-enough-1" });
  assert.equal(login.body.user.role, "mail_staff");
  const asha = as(login.body.token);
  const list = (await asha("GET", "/api/admin/mail")).body.data;
  assert.deepEqual([...new Set(list.items.map((x) => x.box))].sort(), ["sales", "support"]);
  for (const u of ["/api/admin/overview", "/api/admin/mail/staff", "/api/admin/mail/log", "/api/admin/storage", "/api/admin/members", "/api/leads", "/api/admin/orders", "/api/admin/listings", "/api/admin/builders", "/api/admin/whatsapp"]) assert.equal((await asha("GET", u)).status, 403, u);
  assert.equal((await asha("POST", "/api/uploads")).status, 403);
  assert.equal((await asha("GET", "/api/admin/mail?box=billing")).status, 403);
  const bill = db.prepare("SELECT id FROM mail_messages WHERE box = 'billing'").get().id;
  assert.equal((await asha("GET", `/api/admin/mail/m/${bill}`)).status, 404);
  assert.equal((await asha("PATCH", `/api/admin/mail/m/${list.items[0].id}`, { box: "billing" })).status, 403);
  const sale = list.items.find((x) => x.box === "sales").id;
  assert.equal((await asha("POST", "/api/admin/mail/send", { replyTo: sale, text: "Hello" })).status, 403);
  // The answer goes to the writer, whatever the browser says.
  const mine = list.items.find((x) => x.box === "support").id;
  const sent = await asha("POST", "/api/admin/mail/send", { replyTo: mine, text: "Fixed now.", to: "someone@else.in" });
  assert.equal(sent.status, 201);
  const row = db.prepare("SELECT * FROM mail_messages WHERE id = ?").get(sent.body.data.id);
  assert.deepEqual([row.to_text, row.sent_as, row.box, row.direction], ["ravi@buyer.in", "support@homiqueguide.com", "support", "out"]);
  assert.equal((await asha("GET", `/api/admin/mail/m/${mine}`)).body.data.thread.length, 3);
  assert.equal((await admin("POST", "/api/admin/mail/send", { box: "content", to: "bad", text: "" })).status, 400);
  await admin("PUT", `/api/admin/mail/staff/${p.id}`, { active: false });
  assert.equal((await asha("GET", "/api/admin/mail")).status, 401, "turned off at once");
  assert.equal((await as("")("GET", "/api/admin/mail")).status, 401);
});

test("files are saved, never opened; codes are not listed", async () => {
  const b = "--x\r\nContent-Type: text/plain\r\n\r\nSee file\r\n--x\r\nContent-Type: text/html; name=\"a.html\"\r\nContent-Disposition: attachment; filename=\"a.html\"\r\n\r\n<script>1</script>\r\n--x--";
  put(6, eml({ From: "f@y.in", To: "content@homiqueguide.com", Subject: "File", "Message-ID": "<6@y.in>" }, b, 'multipart/mixed; boundary="x"'));
  await box.syncMail();
  const m = (await admin("GET", "/api/admin/mail?box=content")).body.data.items[0];
  assert.equal(m.files, 1);
  const f = await admin("GET", `/api/admin/mail/m/${m.id}/files/0`);
  assert.match(f.headers.get("content-disposition"), /^attachment/);
  assert.match(f.headers.get("content-type"), /octet-stream/);
  assert.match(f.text, /script/);
  assert.equal((await admin("GET", `/api/admin/mail/m/${m.id}/files/9`)).status, 404);
  await sendOtpEmail("p@site.in", "482913", "login");
  const log = JSON.stringify((await admin("GET", "/api/admin/mail/log")).body.data);
  assert.match(log, /Your HomiqueGuide code/);
  assert.doesNotMatch(log, /482913/);
});

test("storage figures add up", async () => {
  db.prepare("INSERT INTO media_files (key, scope, bytes) VALUES ('blog/posts/a.webp','blog',100), ('properties/pune/b.webp','properties',900)").run();
  const s = (await admin("GET", "/api/admin/storage")).body.data;
  assert.deepEqual(s.total, { images: 2, bytes: 1000 });
  assert.deepEqual(s.scopes.map((x) => x.scope), ["properties", "blog"]);
  assert.equal(s.biggest[0].thumb, "/uploads/properties/pune/b-640.webp");
  assert.ok(s.server.disk.total > s.server.disk.free && s.server.database > 0);
  assert.equal(s.account, null);
});
