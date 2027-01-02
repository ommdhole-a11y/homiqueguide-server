// WhatsApp messages we start: only with consent, only approved texts, never too
// many, and the limits that keep the bill in check.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-campaign-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", WA_PHONE_ID: "1", WA_WABA_ID: "2", WA_TOKEN: "t", WA_APP_SECRET: "app-secret", WA_VERIFY_TOKEN: "v", WA_NUMBER: "919000000000", DASHBOARD_URL: "https://my.homiqueguide.com" });
process.env.SMS_PROVIDER = "";
const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const { setConfig, DEFAULTS } = await import("../src/lib/config.js");
const { remindUploads } = await import("../src/lib/waBot.js");
const w = await import("../src/lib/waCampaign.js");
const jwt = (await import("jsonwebtoken")).default;

const PAID = { ...DEFAULTS.wa_auto, mode: "paid" };
let server, base, token;
const realFetch = globalThis.fetch;
let sent = [];
const uploads = [];
let meta = {};
let answer = null;
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
globalThis.fetch = async (url, o) => {
  url = String(url);
  if (url.startsWith("http://127.0.0.1")) return realFetch(url, o);
  if (url.endsWith("/media")) return uploads.push(o.body.get("file")), json({ id: "media1" });
  const body = o?.body ? JSON.parse(o.body) : null;
  if (url.endsWith("/messages")) {
    if (answer) return answer();
    sent.push(body);
    return json({ messages: [{ id: `wamid.${sent.length}.${Math.random()}` }] });
  }
  if (url.includes("/message_templates")) {
    if (body) return (meta[body.name] = { ...body, status: "APPROVED", id: "1" }), json({ id: "1" });
    return json({ data: Object.values(meta) });
  }
  return json({ health_status: { can_send_message: "LIMITED", entities: [{ can_send_message: "LIMITED", errors: [{ error_code: 141010, error_description: "Not verified" }] }] } });
};
before(async () => {
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('admin1', 'Admin', 'a@test.dev', 'x', 'admin')").run();
  token = jwt.sign({ sub: "admin1" }, process.env.JWT_SECRET);
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await admin("POST", "/templates/setup");
  assert.ok(r.body.data.every((x) => x.ok), JSON.stringify(r.body));
});
after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { resetRateLimits(); sent = []; answer = null; db.exec("DELETE FROM wa_outbox; DELETE FROM wa_optin; DELETE FROM user_views; DELETE FROM package_intents"); db.exec("DELETE FROM wa_contacts; DELETE FROM wa_usage"); setConfig("wa_auto", PAID); });

async function call(method, url, body, headers = {}) {
  const r = await realFetch(base + url, { method, headers: { "Content-Type": "application/json", "X-HQ-Client": "1", ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.getSetCookie?.().map((c) => c.split(";")[0]).join("; ") };
}
const admin = (m, u, b) => call(m, `/api/admin/whatsapp${u}`, b, { Authorization: `Bearer ${token}` });
let seq = 7100000000;
async function signup(type = "owner", extra = {}) {
  const phone = String(++seq);
  const r = await call("POST", "/api/account/register", { name: "Asha Patil", email: `u${phone}@test.dev`, phone, password: "Secret123", confirmPassword: "Secret123", accountType: type, acceptTerms: true, whatsappUpdates: true, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.data.id, phone: `+91${phone}`, data: r.body.data, call: (m, u, b) => call(m, u, b, { Cookie: r.cookie }) };
}
async function hook(value) {
  const raw = JSON.stringify({ entry: [{ changes: [{ value }] }] });
  await realFetch(`${base}/api/public/whatsapp`, { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + crypto.createHmac("sha256", "app-secret").update(raw).digest("hex") }, body: raw });
  await new Promise((r) => setTimeout(r, 120));
}
let n = 0;
const says = (phone, body) => hook({ messages: [{ id: `m${++n}`, from: phone.slice(1), type: "text", text: { body } }] });
const HOUR = 3600e3;
const istAt = (h) => { const t = new Date(Date.now() + 5.5 * HOUR); t.setUTCHours(h, 5, 0, 0); return t.getTime() - 5.5 * HOUR; };
const day = istAt(11);
const ago = (h) => new Date(day - h * HOUR).toISOString();
const statusOf = (kind) => db.prepare("SELECT status FROM wa_outbox WHERE kind = ?").all(kind).map((r) => r.status);
const property = (owner, x = {}) => {
  const p = { id: crypto.randomUUID(), city: "Pune", locality: "Baner", price: 65e5, status: "Active", mod: "approved", at: ago(5).replace("T", " ").slice(0, 19), ...x };
  db.prepare(`INSERT INTO properties (id, title, slug, region, city, locality, type, category, purpose, price, status, moderation_status, owner_user_id, created_by, updated_at)
    VALUES (@id, 'Flat ' || @id, @id, 'India', @city, @locality, 'Apartment', 'residential', 'sale', @price, @status, @mod, @owner, @owner, @at)`).run({ ...p, owner });
  return p.id;
};

test("templates follow Meta's shape", () => {
  for (const [name, t] of Object.entries(meta)) {
    const [body, footer, { buttons }] = t.components;
    const blanks = body.text.match(/\{\{\d\}\}/g) || [];
    assert.ok(body.text.length <= 1024 && footer.text.length <= 60 && !/\n{3}/.test(body.text), name);
    assert.ok(!/^\W*\{\{|\{\{\d\}\}\W*$/.test(body.text), `${name} starts or ends with a blank`);
    assert.equal(body.example?.body_text[0].length || 0, blanks.length, name);
    for (const b of buttons) assert.ok(b.text.length <= 25 && (!b.url || b.url.startsWith("https://")), name);
    assert.equal(buttons.some((b) => b.text === w.STOP_LABEL), name !== "hg_receipt", name);
    assert.equal(t.category, name === "hg_receipt" ? "UTILITY" : "MARKETING", name);
  }
});

test("welcome: once, at any hour, and only with consent", async () => {
  const no = await signup("buyer", { whatsappUpdates: undefined });
  assert.equal(no.data.whatsappUpdates, false);
  const yes = await signup("buyer");
  assert.equal(yes.data.whatsappUpdates, true);
  await w.sendDue(istAt(2));
  await w.sendDue(istAt(2));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, yes.phone.slice(1));
  assert.equal(sent[0].template.name, "hg_welcome");
  assert.equal(sent[0].template.components[0].parameters[0].text, "Asha");
});

test("unfinished listing: a reminder in the daytime, none when it was finished", async () => {
  const a = await signup(), b = await signup(), c = await signup("owner", { whatsappUpdates: false });
  db.exec("DELETE FROM wa_outbox");
  const id = property(a.id, { status: "Draft", mod: "draft" });
  const done = property(b.id, { status: "Draft", mod: "draft" });
  property(c.id, { status: "Draft", mod: "draft" });
  property(a.id, { status: "Draft", mod: "draft", at: ago(1).replace("T", " ").slice(0, 19) });
  w.queueListings(day);
  w.queueListings(day);
  assert.equal(statusOf("listing").length, 2);
  await w.sendDue(istAt(2));
  assert.equal(sent.length, 0, "not at night");
  db.prepare("UPDATE properties SET moderation_status = 'pending' WHERE id = ?").run(done);
  await w.sendDue(day);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].template.components[1].parameters, [{ type: "text", text: id }]);
  assert.deepEqual(statusOf("listing").sort(), ["cancelled", "sent"]);
});

test("nearby: a similar home not seen before, not the person's own", async () => {
  const seller = await signup("owner", { whatsappUpdates: false }), buyer = await signup("buyer");
  db.exec("DELETE FROM wa_outbox");
  const seen = property(seller.id);
  property(seller.id, { city: "Nagpur" });
  property(buyer.id);
  const far = property(seller.id, { locality: "Wakad", price: 65e5 });
  const near = property(seller.id, { price: 9e6 });
  assert.equal((await buyer.call("POST", `/api/public/india/properties/${seen}/view`)).status, 204);
  await seller.call("POST", `/api/public/india/properties/${near}/view`);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM user_views").get().n, 1, "only for people who asked for updates");
  w.queueNearby(Date.now());
  assert.equal(statusOf("nearby").length, 0, "still looking");
  db.prepare("UPDATE user_views SET last_at = ?").run(ago(4));
  w.queueNearby(day);
  await w.sendDue(day);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].template.components[1].parameters[0].text, near, "same area first");
  assert.equal(sent[0].template.components[0].parameters[3].text, "₹90 lakh");
  w.queueNearby(day);
  assert.equal(statusOf("nearby").length, 1, `not again so soon (${far})`);
});

test("package: opened and left gets one message; a payment stops it", async () => {
  const a = await signup(), b = await signup();
  db.exec("DELETE FROM wa_outbox");
  for (const x of [a, b]) assert.equal((await x.call("POST", "/api/app/packages/owner_free/open")).status, 200);
  db.prepare("UPDATE package_intents SET opened_at = ?").run(ago(2));
  w.queuePackages(day);
  db.prepare("INSERT INTO subscriptions (id, user_id, plan_code, status) VALUES ('s1', ?, 'owner_free', 'pending')").run(b.id);
  await w.sendDue(day);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].template.components[0].parameters[1].text, "Free Listing");
});

test("weekly: right hours, 2 or 3 days, a new text each time, one message a day", async () => {
  const u = await signup("buyer");
  await signup("buyer", { whatsappUpdates: false });
  db.exec("DELETE FROM wa_outbox");
  const at = (d, h) => Date.parse(`2026-12-${d}T${h}:10:00+05:30`);
  w.queueWeekly(at(28, 11)); // Monday
  w.queueWeekly(at(29, 12));
  assert.equal(statusOf("weekly").length, 0);
  w.queueWeekly(at(29, 11));
  w.queueWeekly(at(29, 11));
  w.queueWeekly(at(31, 18));
  const got = db.prepare("SELECT template FROM wa_outbox").all().map((r) => r.template);
  assert.equal(new Set(got).size, 2);
  assert.ok(!got.includes("hg_week_photo"), "sellers' text is not for buyers");
  db.prepare("UPDATE wa_outbox SET expires_at = '2099'").run();
  await w.sendDue(day);
  await w.sendDue(day + HOUR);
  assert.equal(sent.length, 1, u.phone);
  setConfig("wa_auto", { ...PAID, perWeek: 2 });
  db.exec("DELETE FROM wa_outbox");
  w.queueWeekly(at(31, 18));
  assert.equal(statusOf("weekly").length, 0);
});

test("STOP ends everything, and an Excel upload cannot undo it", async () => {
  const u = await signup();
  await says(u.phone, "STOP");
  assert.equal(w.optedIn(u.phone), false);
  assert.deepEqual(statusOf("welcome"), ["cancelled"]);
  assert.match(sent.at(-1).text.body, /updates on/);
  const r = await admin("POST", "/check", { rows: [{ phone: u.phone }] });
  assert.equal(r.body.data.stopped, 1);
  await says(u.phone, "updates on");
  assert.equal(w.optedIn(u.phone), true);
  await hook({ messages: [{ id: "b1", from: u.phone.slice(1), type: "button", button: { text: w.STOP_LABEL } }] });
  assert.equal(w.optedIn(u.phone), false);
  assert.equal((await u.call("PUT", "/api/app/whatsapp-updates", { on: true })).body.data.whatsappUpdates, true);
  await u.call("POST", "/api/account/me/phone", { phone: "7199999999" });
  assert.equal(w.optedIn(u.phone) || w.optedIn("+917199999999"), false, "consent does not move to a new number");
});

test("Excel campaign: numbers cleaned, consent needed, limits hold, reports counted", async () => {
  const rows = [{ phone: "98220 00001", name: "Ravi Kumar" }, { phone: 9822000002, name: "" }, { phone: "+91-9822000001" }, { phone: "12345" }, { phone: "+447911123456" }, ...Array.from({ length: 5 }, (_, i) => ({ phone: `982200001${i}`, name: "X" }))];
  const c = await admin("POST", "/check", { rows });
  assert.deepEqual([c.body.data.good, c.body.data.badCount, c.body.data.repeated], [7, 2, 1]);
  const ask = { name: "Expo", template: "hg_week_chai", rows, consentNote: "Expo form" };
  assert.equal((await admin("POST", "/campaigns", ask)).status, 400, "no consent, no sending");
  assert.equal((await admin("POST", "/campaigns", { ...ask, consent: true, template: "hg_nearby" })).status, 400);
  assert.equal((await call("POST", "/api/admin/whatsapp/campaigns", ask)).status, 401);
  assert.equal((await admin("POST", "/campaigns", { ...ask, consent: true })).body.data.queued, 7);
  setConfig("wa_auto", { ...PAID, dailyMax: 4 });
  await w.sendDue(day);
  await w.sendDue(day);
  assert.equal(sent.length, 4, "stops at the daily limit");
  const ids = db.prepare("SELECT wamid, phone FROM wa_outbox WHERE status = 'sent' ORDER BY id").all();
  await hook({ statuses: [{ id: ids[0].wamid, status: "read" }, { id: ids[0].wamid, status: "delivered" }, { id: ids[1].wamid, status: "failed", errors: [{ code: 131050, title: "Stopped" }] }] });
  const d = (await admin("GET", "")).body.data.campaigns[0];
  assert.deepEqual(d.counts, { failed: 1, queued: 3, read: 1, sent: 2 });
  assert.equal(w.optedIn(ids[1].phone), false, "stopped inside WhatsApp");
  assert.equal((await admin("POST", `/campaigns/${d.id}/stop`)).body.data.cancelled, 3);
});

test("no payment method: messages wait and are not lost", async () => {
  await signup();
  answer = () => json({ error: { code: 131042, message: "Payment issue" } }, 400);
  await w.sendDue(day);
  assert.deepEqual(statusOf("welcome"), ["queued"]);
  assert.equal(w.health().ready, false);
  answer = null;
  await w.sendDue(day);
  assert.equal(sent.length, 0, "held until WhatsApp says yes");
  await w.syncMeta();
  await w.sendDue(day);
  assert.equal(sent.length, 1);
});

test("staff messages: checked before Meta sees them", async () => {
  for (const body of ["{name}, naya ghar dekhiye aaj hi", "Naya ghar dekhiye aaj hi {name}!", "Hello {{1}} dekhiye naya ghar aaj", "chhota"]) assert.equal((await admin("POST", "/templates", { title: "offer", body })).status, 400, body);
  const good = { title: "New Year Offer!", body: "Namaste {name}, naye saal mein naya ghar?\n\nAaj hi dekhiye." };
  assert.equal((await admin("POST", "/templates", { ...good, label: "Go", link: "https://evil.example/homiqueguide.com" })).status, 400);
  const r = await admin("POST", "/templates", { ...good, label: "Ghar dekhiye", link: "https://homiqueguide.com/properties" });
  assert.equal(r.status, 201);
  assert.match(r.body.data.name, /^hgc_new_year_offer_/);
  assert.ok((await admin("GET", "")).body.data.templates.find((t) => t.name === r.body.data.name).campaign);
});

test("an upload left half way in the chat gets one free reminder", async () => {
  db.prepare("INSERT INTO wa_contacts (phone, last_in_at, step, data, state_at) VALUES ('+919811199999', ?, 'list', '{\"l\":{\"purpose\":\"sale\"}}', ?)").run(ago(3), ago(3));
  await remindUploads(istAt(3));
  await remindUploads(day);
  await remindUploads(day);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].interactive.action.buttons[0].reply.id, "list");
});

test("deleting an account removes consent, views and messages", async () => {
  const u = await signup("buyer");
  db.prepare("INSERT INTO package_intents VALUES (?, 'owner_free', ?)").run(u.id, ago(1));
  assert.equal((await u.call("POST", "/api/app/delete-my-data", { confirm: "DELETE" })).status, 200);
  for (const t of ["wa_optin", "wa_outbox", "package_intents"]) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0, t);
});

test("free mode: nothing paid, only inside an open chat, bot replies kept", async () => {
  assert.equal(DEFAULTS.wa_auto.mode, "free");
  setConfig("wa_auto", DEFAULTS.wa_auto);
  const u = await signup("owner");
  const p = property(u.id, { mod: "draft" });
  w.queueListings(day);
  await w.sendDue(day);
  assert.equal(sent.length, 0, "no open chat, nothing goes");
  const wrote = (h, step = "") => db.prepare("INSERT INTO wa_contacts (phone, last_in_at, step) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET last_in_at = excluded.last_in_at, step = excluded.step").run(u.phone, ago(h), step);
  wrote(25);
  await w.sendDue(day);
  wrote(1, "list");
  await w.sendDue(day);
  assert.equal(sent.length, 0, "chat closed, or an upload is going on");
  wrote(1);
  db.prepare("INSERT INTO wa_usage (month, sent) VALUES (?, 600) ON CONFLICT(month) DO UPDATE SET sent = 600").run(new Date().toISOString().slice(0, 7));
  await w.sendDue(day);
  assert.equal(sent.length, 0, "the rest is for the bot");
  db.exec("UPDATE wa_usage SET sent = 0");
  await w.sendDue(day);
  await w.sendDue(day);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((m) => m.type !== "template" && !/\{\{/.test(JSON.stringify(m))));
  assert.match(sent[0].interactive.body.text, /^Namaste Asha/);
  assert.equal(sent[1].interactive.action.parameters.url, `https://my.homiqueguide.com/properties/${typeof p === "string" ? p : p.id}`);
  assert.deepEqual([...statusOf("welcome"), ...statusOf("listing")], ["sent", "sent"]);
});

test("receipt: PDF in an open chat, paid message only when allowed, once, STOP respected", async () => {
  setConfig("wa_auto", DEFAULTS.wa_auto);
  const u = await signup("owner");
  db.exec("DELETE FROM wa_outbox");
  const bill = (id) => {
    db.prepare("INSERT INTO orders (id, number, user_id, plan_code, snapshot, billing, list_paise, discount_paise, base_paise, tax_paise, total_paise, provider, status) VALUES (?, ?, ?, 'owner_boost', '{}', '{}', 100, 0, 100, 0, 100, 'test', 'paid')").run(id, `N-${id}`, u.id);
    db.prepare("INSERT INTO invoices (id, number, order_id, data, issued_at) VALUES (?, ?, ?, ?, ?)").run(id, `HQR/26-27/${id}`, id, JSON.stringify({ title: "Payment receipt", order: `N-${id}`, seller: { name: "HQ" }, buyer: { name: "Asha" }, item: "Boost", list: 100, discount: 0, base: 100, total: 100, taxes: [] }), ago(0));
    w.receiptWhatsApp({ orderId: id, phone: u.phone, name: "Asha Rao", plan: "Seller Boost", amount: "₹1", number: `HQR/26-27/${id}` });
  };
  bill("r1");
  await w.sendDue(day);
  await w.sendReceipts();
  assert.equal(sent.length, 0, "chat closed in free mode: it waits");
  db.prepare("INSERT INTO wa_contacts (phone, last_in_at) VALUES (?, ?)").run(u.phone, ago(1));
  assert.ok(w.canSendReceipt(u.phone));
  await w.sendReceipts();
  await w.sendReceipts();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].document.filename, "HQR-26-27-r1.pdf");
  assert.match(sent[0].document.caption, /^Namaste Asha,[\s\S]*Seller Boost[\s\S]*₹1\n/);
  assert.equal(Buffer.from(await uploads[0].arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  db.exec("DELETE FROM wa_contacts");
  await w.syncMeta();
  assert.ok(!w.canSendReceipt(u.phone));
  setConfig("wa_auto", { ...DEFAULTS.wa_auto, receiptPaid: true });
  bill("r2");
  await w.sendReceipts();
  assert.equal(sent[1].template.name, "hg_receipt");
  assert.equal(sent[1].template.components[1].parameters[0].text, "r2");
  assert.deepEqual(statusOf("receipt"), ["sent", "sent"]);
  w.optOut(u.phone);
  bill("r3");
  assert.equal(statusOf("receipt").length, 2, "STOP wins");
});

test("receipts only: the receipt goes, the bot and every other message stay off", async () => {
  setConfig("wa_auto", { ...PAID, receiptPaid: true });
  const u = await signup("owner");
  db.exec("DELETE FROM wa_outbox");
  const phone = u.phone;
  db.prepare("INSERT INTO orders (id, number, user_id, plan_code, snapshot, billing, list_paise, discount_paise, base_paise, tax_paise, total_paise, provider, status) VALUES ('only1', 'N-only1', ?, 'owner_boost', '{}', '{}', 100, 0, 100, 0, 100, 'test', 'paid')").run(u.id);
  db.prepare("INSERT INTO invoices (id, number, order_id, data, issued_at) VALUES ('only1', 'HQR/only1', 'only1', '{}', ?)").run(ago(0));
  w.welcomeWhatsApp({ phone, name: "Asha" });
  w.receiptWhatsApp({ orderId: "only1", phone, name: "Asha", plan: "Boost", amount: "₹1", number: "HQR/only1" });
  await w.syncMeta();
  const t = process.env.WA_TOKEN;
  delete process.env.WA_TOKEN;
  process.env.WA_TOKEN_OFF = t;
  try {
    await w.runWhatsApp();
    assert.equal(sent.length, 0, "off without the switch");
    assert.ok(!w.canSendReceipt(phone));
    process.env.WA_RECEIPTS = "on";
    assert.ok(w.canSendReceipt(phone));
    await w.runWhatsApp();
    assert.deepEqual(sent.map((m) => m.template.name), ["hg_receipt"]);
    assert.equal((await call("GET", "/api/app/phone-check", null, { cookie: u.cookie || "" })).body?.data?.available ?? false, false);
  } finally {
    process.env.WA_TOKEN = t;
    delete process.env.WA_RECEIPTS;
    delete process.env.WA_TOKEN_OFF;
  }
});

test("free mode: Excel numbers are sent by hand and remembered", async () => {
  setConfig("wa_auto", DEFAULTS.wa_auto);
  const rows = [{ phone: "9822000001", name: "Ravi" }];
  assert.equal((await admin("POST", "/campaigns", { name: "Expo", template: "hg_week_chai", rows, consent: true, consentNote: "Expo form" })).status, 400);
  assert.equal((await admin("POST", "/by-hand", { ...rows[0], consentNote: "Expo form" })).status, 400);
  assert.equal((await admin("POST", "/by-hand", { ...rows[0], consent: true, consentNote: "Expo form" })).status, 201);
  assert.ok((await admin("POST", "/check", { rows })).body.data.list[0].openedAt);
  await says("+919822000001", "STOP");
  assert.equal((await admin("POST", "/by-hand", { ...rows[0], consent: true, consentNote: "Expo form" })).status, 400);
});
