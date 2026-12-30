// Package sales: price, payment, start and end, receipts, refunds, package
// leads, suggestions, partners and who may see what.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-commerce-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", SMS_PROVIDER: "console", NODE_ENV: "test", PAYMENTS_TEST: "true", UPI_ID: "shop@upi", RAZORPAY_KEY_ID: "rzp_test_1", RAZORPAY_KEY_SECRET: "key-secret", RAZORPAY_WEBHOOK_SECRET: "hook-secret" });

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const { DEFAULTS, setConfig } = await import("../src/lib/config.js");
const { getPlan, runPackages, startWaiting } = await import("../src/lib/plans.js");
const { quote, reconcile, salesBlockers, settle, getOrder } = await import("../src/lib/commerce.js");
const { MIGRATIONS } = await import("../src/migrations.js");
const bcrypt = (await import("bcryptjs")).default;
const jwt = (await import("jsonwebtoken")).default;
const sharp = (await import("sharp")).default;

// Razorpay is played by this table; nothing leaves the computer.
const rzp = { orders: 0, payments: {}, refund: () => ({ id: "rfnd_" + crypto.randomUUID().slice(0, 8), status: "processed" }) };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, o) => {
  const u = String(url);
  if (!u.startsWith("https://api.razorpay.com/v1")) return realFetch(url, o);
  const at = u.slice(27);
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
  if (at === "/orders") return json({ id: `order_${++rzp.orders}` });
  if (at.endsWith("/refund")) { const r = rzp.refund(JSON.parse(o.body)); return r.error ? json(r, r.status) : json(r); }
  if (at.startsWith("/orders/")) return json({ items: Object.values(rzp.payments).filter((p) => p.order_id === at.split("/")[2]) });
  return json(rzp.payments[at.split("/")[2]]);
};
const pay = (id, order_id, amount, status = "captured") => (rzp.payments[id] = { id, order_id, amount, currency: "INR", method: "upi", status });
const sign = (key, data) => crypto.createHmac("sha256", key).update(data).digest("hex");

let server;
let base;
let adminToken;
const realLog = console.log;

before(async () => {
  console.log = () => {};
  db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('admin1', 'Admin', 'admin@test.dev', ?, 'admin')").run(
    bcrypt.hashSync("AdminPass1", 4)
  );
  adminToken = jwt.sign({ sub: "admin1" }, process.env.JWT_SECRET);
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  console.log = realLog;
  server.close();
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => resetRateLimits());

function client() {
  let cookie = "";
  const self = {
    async call(method, url, body, headers = {}) {
      const res = await fetch(base + url, {
        method,
        redirect: "manual",
        headers: { "Content-Type": "application/json", "X-HQ-Client": "1", ...(cookie ? { Cookie: cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const c of res.headers.getSetCookie?.() || []) {
        const [pair] = c.split(";");
        if (pair.startsWith("hq_session=")) cookie = pair === "hq_session=" ? "" : pair;
      }
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* empty */
      }
      return { status: res.status, body: json };
    },
    async upload(buf, name = "photo.png", query = "") {
      const fd = new FormData();
      fd.append("file", new Blob([buf]), name);
      const res = await fetch(`${base}/api/app/uploads${query}`, { method: "POST", headers: { "X-HQ-Client": "1", Cookie: cookie }, body: fd });
      return { status: res.status, body: await res.json() };
    },
  };
  return self;
}

const admin = (method, url, body) => client().call(method, url, body, { Authorization: `Bearer ${adminToken}` });

let seq = 7000000000;
async function signup(type, extra = {}) {
  const c = client();
  const phone = String(++seq);
  const sent = await c.call("POST", "/api/account/otp/send", { phone, purpose: "signup" });
  const ok = await c.call("POST", "/api/account/otp/verify-signup", { phone, code: sent.body.devCode });
  const email = `${type}${phone}@test.dev`;
  // Some tests sign up many accounts from one IP; each signup now sends two codes.
  resetRateLimits();
  const mail = await c.call("POST", "/api/account/otp/email/send", { email, purpose: "signup" });
  const ev = await c.call("POST", "/api/account/otp/email/verify-signup", { email, code: mail.body.devCode });
  const r = await c.call("POST", "/api/account/register", {
    name: extra.name || `${type} user`,
    email,
    emailTicket: ev.body.data.emailTicket,
    phone,
    password: "Secret123",
    confirmPassword: "Secret123",
    accountType: type,
    acceptTerms: true,
    phoneTicket: ok.body.data.phoneTicket,
    ...(["agency", "developer"].includes(type) ? { company: { name: extra.company || `${type} Co`, city: "Pune" } } : {}),
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  c.account = r.body.data;
  c.phone = phone;
  return c;
}

let png;
async function photo() {
  png ||= await sharp({ create: { width: 64, height: 48, channels: 3, background: "#6633ec" } }).png().toBuffer();
  return png;
}

const listing = {
  title: "Sunny 2 BHK apartment near the park",
  purpose: "sale",
  category: "residential",
  type: "Apartment",
  bhk: 2,
  bathrooms: 2,
  price: 8500000,
  carpetArea: 950,
  city: "Pune",
  locality: "Baner",
  description: "Bright corner flat with two balconies, covered parking and a view of the park.",
  amenities: ["Lift", "Parking"],
};

// Creates a listing with a photo, submits it and has the admin approve it.
async function liveListing(c, extra = {}) {
  const created = await c.call("POST", "/api/app/properties", { ...listing, ...extra });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const up = await c.upload(await photo());
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const media = await c.call("PUT", `/api/app/properties/${id}/media`, { items: [{ kind: "image", url: up.body.data.url }] });
  assert.equal(media.status, 200);
  assert.equal((await c.call("POST", `/api/app/properties/${id}/submit`)).status, 200);
  assert.equal((await admin("POST", `/api/admin/properties/${id}/moderate`, { action: "approve" })).status, 200);
  return (await c.call("GET", `/api/app/properties/${id}`)).body.data;
}


const RULES = { definition: "A person who asked about property in your city.", delivery: "Within the package period.", unused: "Carried until delivered.", reportDays: 3, duplicateDays: 30 };
const SELLER = { salesOpen: true, whatsappAlerts: true, sellerName: "HQ Test Seller", gstin: "27AAPFU0939F1ZV", address: "1 Test Road, Nagpur", state: "Maharashtra", sac: "998365", invoicePrefix: "HQ" };
const billing = { name: "Asha Rao", email: "asha@test.dev", phone: "9876543210", address: "12 Lake Road", city: "Pune", state: "Maharashtra", postalCode: "411045" };
function openSales(extra = {}) {
  assert.equal(setConfig("commerce", { ...SELLER, ...extra }), null);
  assert.equal(setConfig("lead_rules", RULES), null);
  db.prepare("UPDATE plans SET refund_policy = 'Seven days.', active = 1, gst_rate = 18").run();
}
const buy = (c, plan, extra = {}) => c.call("POST", "/api/app/orders", { plan, billing, accept: true, provider: "test", ...extra });
async function bought(c, plan, extra) {
  const o = await buy(c, plan, extra);
  assert.equal(o.status, 201, JSON.stringify(o.body));
  const r = await c.call("POST", `/api/app/orders/${o.body.data.order.id}/confirm`, { result: "ok" });
  assert.equal(r.body.data.result, "paid", JSON.stringify(r.body));
  return r.body.data.order;
}

test("nothing can be sold until the business settings are complete", async () => {
  const c = await signup("agent");
  const list = (await client().call("GET", "/api/public/india/plans")).body;
  assert.deepEqual(list.data.filter((p) => p.audience === "agent").map((p) => [p.price, p.durationDays, p.leads]), [[3999, 30, "20–25"], [9999, 30, "40+"], [24999, 60, "90+"], [49999, 60, "180–200"]]);
  assert.ok(!list.data.some((p) => p.canBuy || ["owner_featured", "owner_premium", "owner_boost", "seller_boost"].includes(p.code)), "drafts are not public");
  assert.deepEqual(list.data.filter((p) => p.audience === "developer").map((p) => [p.price, p.durationDays, p.leads]), [[14999, 60, ""], [29999, 90, ""], [59999, 180, ""]]);
  assert.equal((await buy(c, "agent_growth")).status, 409);
  // The written rules exist from the start: no GST, no refund, late leads still come.
  assert.equal(getPlan("agent_growth").gst_rate, 0);
  assert.match(getPlan("agent_growth").refund_policy, /Payments are final[^]*keep sending leads/);
  assert.doesNotMatch(getPlan("owner_boost").refund_policy, /leads/);
  assert.ok(!salesBlockers(getPlan("agent_growth")).some((b) => /GST|refund|lead rules/.test(b)));
  assert.match(salesBlockers(getPlan("agent_growth")).join(), /switched off[^]*business name/);
  openSales({ whatsappAlerts: false });
  assert.match(salesBlockers(getPlan("agent_growth")).join(), /WhatsApp/);
  openSales();
  assert.deepEqual(salesBlockers(getPlan("agent_growth")), []);
});

test("price: GST inside or on top, never shown without a GSTIN, coupon limits", async () => {
  const c = await signup("agent");
  const p = getPlan("agent_starter_plan");
  assert.deepEqual([quote(p, c.account.id).base, quote(p, c.account.id).tax, quote(p, c.account.id).total], [338898, 61002, 399900]);
  assert.equal(quote({ ...p, gst_inclusive: 0 }, c.account.id).total, 399900 + 71982);
  assert.equal((await admin("PUT", "/api/admin/coupons/SAVE10", { kind: "percent", value: 10, planCodes: ["agent_starter_plan"] })).status, 200);
  assert.equal(quote(p, c.account.id, "save10").total, 359910);
  assert.throws(() => quote(getPlan("agent_growth"), c.account.id, "SAVE10"), /not valid/);
  await bought(c, "agent_starter_plan", { coupon: "SAVE10" });
  assert.throws(() => quote(p, c.account.id, "SAVE10"), /already used/);
  setConfig("commerce", { ...SELLER, gstin: "", sac: "" });
  assert.equal(quote(p, c.account.id).tax, 0);
  openSales();
});

test("the server decides price and payment; the same payment counts once", async () => {
  const c = await signup("agent");
  const o = await buy(c, "agent_growth", { provider: "razorpay", total: 1, price: 1 });
  assert.equal(o.body.data.order.total, 9999);
  const id = o.body.data.order.id;
  const rid = o.body.data.client.orderId;
  assert.equal((await buy(c, "agent_growth", { provider: "razorpay" })).body.data.order.id, id, "pressing Pay again is the same order");
  pay("pay_A", rid, 999900);
  const good = { razorpay_payment_id: "pay_A", razorpay_signature: sign("key-secret", `${rid}|pay_A`) };
  assert.equal((await c.call("POST", `/api/app/orders/${id}/confirm`, { ...good, razorpay_signature: "0".repeat(64) })).status, 400);
  assert.equal(getOrder(id).status, "created", "a claim from the browser starts nothing");
  for (let i = 0; i < 3; i++) assert.equal((await c.call("POST", `/api/app/orders/${id}/confirm`, good)).body.data.result, "paid");
  for (const t of ["subscriptions", "invoices", "payments"]) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE order_id = ?`).get(id).n, 1, t);
  // A second real payment for the order is kept and flagged for a refund.
  assert.equal(settle(getOrder(id), { id: "pay_B", amount: 999900, currency: "INR", status: "captured" }), "duplicate");
  assert.match(getOrder(id).problem, /twice/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM subscriptions WHERE order_id = ?").get(id).n, 1);
});

test("webhook: signature, repeat, wrong amount, failed, and the hourly check", async () => {
  const c = await signup("agent");
  const make = async (plan) => { const r = await buy(c, plan, { provider: "razorpay" }); return [r.body.data.order.id, r.body.data.client.orderId]; };
  const hook = async (body, event, secret = "hook-secret") => {
    const raw = JSON.stringify(body);
    return (await realFetch(`${base}/api/public/payments/razorpay/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "X-Razorpay-Signature": sign(secret, raw), "X-Razorpay-Event-Id": event }, body: raw })).status;
  };
  const ev = (event, id, order_id, amount, status = "captured") => ({ event, payload: { payment: { entity: { id, order_id, amount, currency: "INR", status } } } });
  const [a, ra] = await make("agent_starter_plan");
  assert.equal(await hook(ev("payment.captured", "pay_1", ra, 399900), "e1", "wrong"), 400);
  assert.equal(getOrder(a).status, "created");
  assert.equal(await hook(ev("payment.failed", "pay_0", ra, 399900, "failed"), "e0"), 200);
  assert.equal(getOrder(a).status, "failed");
  assert.equal(await hook(ev("payment.captured", "pay_1", ra, 399900), "e1"), 200);
  assert.equal(await hook(ev("payment.captured", "pay_1", ra, 399900), "e1"), 200);
  assert.equal(await hook(ev("order.paid", "pay_1", ra, 399900), "e2"), 200);
  assert.equal(getOrder(a).status, "paid");
  assert.equal(getOrder(a).problem, "");
  const [b, rb] = await make("agent_growth");
  await hook(ev("payment.captured", "pay_2", rb, 100), "e3");
  assert.equal(getOrder(b).status, "created");
  assert.match(getOrder(b).problem, /does not match/);
  const [d, rd] = await make("agent_premium");
  pay("pay_3", rd, 2499900);
  db.prepare("UPDATE orders SET created_at = datetime('now','-1 hour') WHERE id = ?").run(d);
  await reconcile();
  assert.equal(getOrder(d).status, "paid", "lost webhook is found");
});

test("UPI: one reference once, staff approve or reject", async () => {
  const a = await signup("agent"), b = await signup("agent");
  const one = async (c) => (await buy(c, "agent_growth", { provider: "upi" })).body.data;
  const oa = await one(a), ob = await one(b);
  assert.match(oa.client.link, /am=9999\.00/);
  assert.equal((await a.call("POST", `/api/app/orders/${oa.order.id}/utr`, { utr: "12" })).status, 400);
  assert.equal((await a.call("POST", `/api/app/orders/${oa.order.id}/utr`, { utr: "412345678901" })).status, 200);
  assert.equal((await b.call("POST", `/api/app/orders/${ob.order.id}/utr`, { utr: "412345678901" })).status, 409);
  assert.equal(getOrder(oa.order.id).status, "checking");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM subscriptions WHERE order_id = ?").get(oa.order.id).n, 0);
  assert.equal((await a.call("POST", `/api/app/orders/${oa.order.id}/confirm`, {})).status, 409, "a buyer cannot approve");
  assert.equal((await admin("POST", `/api/admin/orders/${oa.order.id}`, { action: "approve" })).status, 200);
  assert.equal((await admin("POST", `/api/admin/orders/${oa.order.id}`, { action: "approve" })).status, 409);
  assert.equal(getOrder(oa.order.id).status, "paid");
  await b.call("POST", `/api/app/orders/${ob.order.id}/utr`, { utr: "412345678902" });
  assert.equal((await admin("POST", `/api/admin/orders/${ob.order.id}`, { action: "reject", note: "Not in the bank" })).status, 200);
  assert.equal((await b.call("GET", `/api/app/orders/${ob.order.id}`)).body.data.problem, "Not in the bank");
});

test("a promotion starts when the listing goes live and ends on time", async () => {
  const c = await signup("owner");
  const draft = (await c.call("POST", "/api/app/properties", listing)).body.data;
  assert.equal((await buy(c, "owner_premium")).status, 400, "needs a property");
  const other = await signup("owner");
  assert.equal((await buy(other, "owner_premium", { propertyId: draft.id })).status, 400, "not someone else's property");
  const o = await bought(c, "owner_premium", { propertyId: draft.id });
  assert.equal(o.package.status, "waiting");
  const up = await c.upload(await photo());
  await c.call("PUT", `/api/app/properties/${draft.id}/media`, { items: [{ kind: "image", url: up.body.data.url }] });
  await c.call("POST", `/api/app/properties/${draft.id}/submit`);
  await admin("POST", `/api/admin/properties/${draft.id}/moderate`, { action: "approve" });
  const sub = db.prepare("SELECT * FROM subscriptions WHERE order_id = ?").get(o.id);
  assert.equal(sub.status, "active");
  assert.equal(db.prepare("SELECT featured_until f FROM properties WHERE id = ?").get(draft.id).f, sub.ends_at);
  assert.equal((await c.call("POST", `/api/app/properties/${draft.id}/feature`)).status, 409);
  // Bought again: queued behind the first, no paid day is lost.
  const again = await bought(c, "owner_premium", { propertyId: draft.id });
  assert.equal(again.package.status, "waiting");
  db.prepare("UPDATE subscriptions SET ends_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(sub.id);
  runPackages();
  assert.equal(db.prepare("SELECT status FROM subscriptions WHERE order_id = ?").get(again.id).status, "active");
  db.prepare("UPDATE subscriptions SET ends_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?").run(again.id);
  runPackages();
  assert.equal(db.prepare("SELECT featured_until f FROM properties WHERE id = ?").get(draft.id).f, null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM promotions WHERE property_id = ? AND status <> 'expired'").get(draft.id).n, 0);
});

test("receipts: tax split by state, numbers in order, only for the buyer, never edited", async () => {
  const c = await signup("agent"), other = await signup("agent");
  const a = await bought(c, "agent_starter_plan");
  const b = await bought(c, "agent_growth", { billing: { ...billing, state: "Karnataka" } });
  const inv = (id) => { const r = db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(id); return { ...r, data: JSON.parse(r.data) }; };
  assert.deepEqual(inv(a.id).data.taxes.map((t) => t[0]), ["CGST", "SGST"]);
  assert.deepEqual(inv(b.id).data.taxes.map((t) => t[0]), ["IGST"]);
  assert.equal(inv(a.id).data.taxes[0][2] + inv(a.id).data.taxes[1][2], 61002);
  assert.equal(Number(inv(b.id).number.split("/")[2]), Number(inv(a.id).number.split("/")[2]) + 1);
  assert.ok(inv(a.id).number.length <= 16);
  assert.throws(() => db.prepare("UPDATE invoices SET data = '{}'").run(), /cannot be changed/);
  setConfig("commerce", { ...SELLER, gstin: "", sac: "" });
  db.prepare("UPDATE plans SET gst_rate = 0 WHERE code = 'agent_premium'").run();
  const plain = await bought(c, "agent_premium");
  assert.equal(inv(plain.id).data.title, "Payment receipt");
  assert.equal(inv(plain.id).data.taxes.length, 0);
  openSales();
  for (const u of ["", "/invoice.pdf"]) assert.equal((await other.call("GET", `/api/app/orders/${a.id}${u}`)).status, 404);
  assert.equal((await other.call("POST", `/api/app/orders/${a.id}/confirm`, { result: "ok" })).status, 404);
  assert.equal((await client().call("GET", `/api/app/orders/${a.id}`)).status, 401);
  assert.equal((await c.call("GET", "/api/app/orders")).body.data.length, 3);
  assert.equal((await c.call("GET", `/api/app/orders/${a.id}/invoice.pdf`)).status, 200);
  assert.equal((await admin("GET", `/api/admin/orders/${a.id}/invoice.pdf`)).status, 200);
});

test("refund: never more than paid, a refusal can be retried, silence blocks, full ends the package", async () => {
  const c = await signup("agent");
  const o = await bought(c, "agent_starter_plan");
  const refund = (id, amount, extra = {}) => admin("POST", `/api/admin/orders/${id}`, { action: "refund", amount, note: "Asked in time", ...extra });
  assert.equal((await refund(o.id, 5000)).status, 400);
  assert.equal((await refund(o.id, 1000)).body.data.status, "partially_refunded");
  assert.equal(db.prepare("SELECT status FROM subscriptions WHERE order_id = ?").get(o.id).status, "active");
  assert.equal((await refund(o.id, 3000)).status, 400);
  assert.equal((await refund(o.id, 2999)).body.data.status, "refunded");
  assert.equal(db.prepare("SELECT status FROM subscriptions WHERE order_id = ?").get(o.id).status, "refunded");
  const r = (await buy(c, "agent_growth", { provider: "razorpay" })).body.data;
  settle(getOrder(r.order.id), { id: "pay_R", amount: 999900, currency: "INR", status: "captured" });
  const normal = rzp.refund;
  rzp.refund = () => ({ error: { description: "No balance" }, status: 400 });
  assert.equal((await refund(r.order.id, 9999)).status, 502);
  rzp.refund = () => ({ error: {}, status: 500 });
  assert.equal((await refund(r.order.id, 9999)).status, 502);
  rzp.refund = normal;
  assert.equal((await refund(r.order.id, 9999)).status, 400, "an unanswered refund may have gone out");
});

test("package leads: consent, no repeats, limit, only the broker sees them, bad ones replaced", async () => {
  const c = await signup("agent"), other = await signup("agent");
  const o = await bought(c, "agent_starter_plan");
  const sub = db.prepare("SELECT id FROM subscriptions WHERE order_id = ?").get(o.id).id;
  const add = db.prepare("INSERT INTO leads (id, name, email, phone, interest, region, message, source) VALUES (?, ?, 'x@test.dev', ?, 'buying', 'India', '', 'contact')");
  for (let i = 0; i < 28; i++) add.run(`pl${i}`, `Person ${i}`, `+9198000000${String(i === 27 ? 0 : i).padStart(2, "0")}`);
  const give = (ids, consent = true) => admin("POST", `/api/admin/subscriptions/${sub}/leads`, { ids, consent });
  assert.equal((await give(["pl0"], false)).status, 400);
  assert.equal((await give(["pl0", "pl27"])).body.data.done, 1, "same phone twice");
  assert.equal((await give(["pl0"])).body.data.done, 0);
  assert.equal((await give(Array.from({ length: 26 }, (_, i) => `pl${i + 1}`))).body.data.done, 24, "stops at 25");
  assert.equal((await c.call("GET", "/api/app/leads/pl1")).status, 200);
  assert.equal((await other.call("GET", "/api/app/leads/pl1")).status, 404);
  assert.equal((await other.call("POST", "/api/app/leads/pl1/report", { reason: "Wrong number" })).status, 404);
  assert.equal((await c.call("POST", "/api/app/leads/pl1/report", { reason: "Wrong number" })).status, 200);
  assert.equal((await admin("POST", "/api/admin/lead-disputes/pl1", { accept: true })).status, 200);
  assert.equal((await c.call("GET", "/api/app/packages")).body.data.subscriptions[0].leads.delivered, 24);
  assert.equal((await give(["pl26"])).body.data.done, 1);
  // After the end date: nothing more once the minimum is met, else only what is missing.
  db.prepare("UPDATE subscriptions SET status = 'expired', ends_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(sub);
  add.run("late1", "Late One", "+919700000001");
  add.run("late2", "Late Two", "+919700000002");
  assert.equal((await give(["late1"])).status, 409);
  db.prepare("DELETE FROM lead_allocations WHERE lead_id IN ('pl0','pl2','pl3','pl4','pl5','pl6')").run();
  assert.equal((await give(["late1", "late2"])).body.data.done, 1, "19 of 20: one is owed");
  db.prepare("UPDATE subscriptions SET status = 'refunded' WHERE id = ?").run(sub);
  db.prepare("DELETE FROM lead_allocations WHERE lead_id = 'pl7'").run();
  assert.equal((await give(["late2"])).status, 409);
});

test("builder package: featured places, company page and no lead promise", async () => {
  const c = await signup("developer");
  const o = await bought(c, "builder_launch");
  assert.equal(o.package.status, "active");
  const d = (await c.call("GET", "/api/app/packages")).body.data;
  assert.deepEqual(d.featured, { allowed: 1, used: 0 });
  assert.ok(d.page, "company page is included");
  assert.equal(d.subscriptions[0].leads, null);
  const ids = [];
  for (let i = 0; i < 2; i++) ids.push((await liveListing(c)).id);
  assert.equal((await c.call("POST", `/api/app/properties/${ids[0]}/feature`, { on: true })).status, 200);
  assert.equal((await c.call("POST", `/api/app/properties/${ids[1]}/feature`, { on: true })).status, 402, "one place only");
});

test("suggestion after a listing: fits, never repeats after no, never for others", async () => {
  const c = await signup("owner"), other = await signup("owner");
  const p = (await c.call("POST", "/api/app/properties", listing)).body.data;
  const ask = (x, b = {}) => x.call("POST", `/api/app/properties/${p.id}/recommend`, b);
  assert.equal((await ask(c)).body.data.plan.code, "owner_featured");
  assert.equal((await ask(c, { urgency: "urgent" })).body.data.plan.code, "owner_boost");
  assert.equal((await ask(other)).status, 404);
  await c.call("POST", `/api/app/properties/${p.id}/recommend/result`, { result: "dismissed" });
  assert.equal((await ask(c)).body.data, null);
  assert.equal((await ask(c, { again: true })).body.data.plan.code, "owner_featured");
  await bought(c, "owner_featured", { propertyId: p.id });
  assert.equal((await ask(c, { again: true })).body.data, null, "already promoted");
  const agent = await signup("agent");
  const q = (await agent.call("POST", "/api/app/properties", listing)).body.data;
  assert.equal((await agent.call("POST", `/api/app/properties/${q.id}/recommend`, { need: "high" })).body.data.plan.code, "agent_premium");
});

test("listing goes live: one notification and one WhatsApp message, only with consent", async () => {
  const offers = (c) => db.prepare("SELECT title, body, link FROM notifications WHERE user_id = ? AND link LIKE '/properties?promote=%'").all(c.account.id);
  const wa = (c) => db.prepare("SELECT template, url FROM wa_outbox WHERE phone = ? AND ref LIKE 'live:%'").all(db.prepare("SELECT phone FROM users WHERE id = ?").get(c.account.id).phone);
  const yes = await signup("owner"), no = await signup("owner"), broker = await signup("agent");
  const phone = db.prepare("SELECT phone FROM users WHERE id = ?").get(yes.account.id).phone;
  db.prepare("INSERT OR REPLACE INTO wa_optin (phone, user_id, name, source, opted_at) VALUES (?, ?, 'A', 'signup', 'x')").run(phone, yes.account.id);
  const p = await liveListing(yes);
  assert.equal(offers(yes).length, 1);
  assert.match(offers(yes)[0].body, /Featured Property, ₹499 for 7 days/);
  assert.equal(offers(yes)[0].link, `/properties?promote=${p.id}`);
  assert.deepEqual(wa(yes).map((m) => ({ ...m })), [{ template: "hg_listing_live", url: p.id }]);
  await admin("POST", `/api/admin/properties/${p.id}/moderate`, { action: "approve" });
  assert.equal(offers(yes).length, 1, "approved again: no second one");
  await liveListing(no);
  assert.equal(offers(no).length, 1);
  assert.equal(wa(no).length, 0, "no WhatsApp without consent");
  await liveListing(broker);
  await liveListing(broker);
  assert.equal(offers(broker).length, 1, "a broker hears it once in 30 days");
  assert.match(offers(broker)[0].title, /more leads/);
  // Nothing on sale: nothing is said.
  setConfig("commerce", { ...SELLER, salesOpen: false });
  const quiet = await signup("owner");
  await liveListing(quiet);
  assert.equal(offers(quiet).length, 0);
  openSales();
});

test("admin changes a price from the list: checked, recorded, and old orders keep theirs", async () => {
  const c = await signup("agent");
  const { body } = await buy(c, "agent_starter_plan");
  const set = (b) => admin("PATCH", "/api/admin/plans/agent_starter_plan", b);
  assert.equal((await client().call("PATCH", "/api/admin/plans/agent_starter_plan", { price: 1 })).status, 401);
  assert.equal((await c.call("PATCH", "/api/admin/plans/agent_starter_plan", { price: 1 })).status >= 401, true, "members cannot");
  for (const b of [{ price: 0 }, { price: -5 }, { price: "abc" }, { durationDays: 0 }, { active: "no" }]) assert.equal((await set(b)).status, 400, JSON.stringify(b));
  assert.equal(getPlan("agent_starter_plan").price_paise, 399900);
  const was = getPlan("agent_starter_plan");
  assert.equal((await set({ price: 4499, durationDays: 45 })).status, 200);
  const now = getPlan("agent_starter_plan");
  assert.deepEqual({ ...now, price: 0, price_paise: 0, duration_days: 0 }, { ...was, price: 0, price_paise: 0, duration_days: 0 }, "nothing else moves");
  const seen = async () => (await client().call("GET", "/api/public/india/plans")).body.data.find((p) => p.code === "agent_starter_plan");
  assert.deepEqual([(await seen()).price, (await seen()).durationDays], [4499, 45]);
  assert.equal(db.prepare("SELECT total_paise FROM orders WHERE id = ?").get(body.data.order.id).total_paise, 399900);
  await set({ active: false });
  assert.equal(await seen(), undefined);
  const row = (await admin("GET", "/api/admin/plans")).body.data.find((p) => p.code === "agent_starter_plan");
  assert.deepEqual(row.history.map((h) => [h.before.price, h.after.price, h.after.active]), [[4499, 4499, false], [3999, 4499, true]]);
  await set({ price: 3999, durationDays: 30, active: true });
});

test("callback and partner: consent, one lead per day, commission only when set", async () => {
  const form = { name: "Ravi Kumar", phone: "9811111111", email: "ravi@test.dev", city: "Pune", category: "agent", query: "Call me", consent: true };
  const send = (b) => client().call("POST", "/api/public/india/callback", b);
  assert.equal((await send({ ...form, consent: false })).status, 400);
  assert.equal((await send(form)).status, 201);
  assert.equal((await send(form)).body.duplicate, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM leads WHERE source = 'packages_agent'").get().n, 1);

  const partner = await signup("channel_partner");
  const app = { name: "Neha", phone: partner.phone, email: partner.account.email, city: "Pune", consent: true };
  assert.equal((await partner.call("POST", "/api/public/india/partner-application", app)).status, 201);
  assert.equal((await client().call("POST", "/api/public/india/partner-application", app)).status, 409);
  const id = db.prepare("SELECT id FROM partner_applications").get().id;
  assert.equal((await admin("POST", `/api/admin/partners/${id}`, { status: "approved" })).status, 200);
  const code = (await partner.call("GET", "/api/app/partner-programme")).body.data.code;
  const c = await signup("agent");
  const via = async (who, plan) => {
    const o = await who.call("POST", "/api/app/orders", { plan, billing, accept: true, provider: "test" }, {});
    db.prepare("UPDATE orders SET partner_id = ? WHERE id = ?").run(id, o.body.data.order.id);
    await who.call("POST", `/api/app/orders/${o.body.data.order.id}/confirm`, { result: "ok" });
  };
  await via(c, "agent_starter_plan");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM partner_commissions").get().n, 0, "no rate, no promise");
  await admin("POST", `/api/admin/partners/${id}`, { commissionPct: 5 });
  await via(c, "agent_growth");
  assert.equal(db.prepare("SELECT amount_paise n FROM partner_commissions").get().n, Math.round(847373 * 0.05));
  assert.match(code, /^HG/);
  const { partnerFrom } = await import("../src/lib/commerce.js");
  const req = { headers: { cookie: `hq_ref=${code}` } };
  assert.equal(partnerFrom(req, c.account.id), id);
  assert.equal(partnerFrom(req, partner.account.id), null, "not on your own purchase");
});

test("broker page: only with a package, only live homes, no phone number", async () => {
  const c = await signup("agent");
  assert.equal((await c.call("PUT", "/api/app/landing-page", { slug: "asha-homes" })).status, 402);
  await bought(c, "agent_starter_plan");
  assert.equal((await c.call("PUT", "/api/app/landing-page", { slug: "Asha Homes" })).body.data.slug, "asha-homes");
  await liveListing(c);
  // A QR card printed with an earlier address still opens the page, and nobody else can take that address.
  assert.equal((await c.call("PUT", "/api/app/landing-page", { slug: "asha-new" })).status, 200);
  assert.equal((await client().call("GET", "/api/public/india/dealers/asha-homes")).body.data.slug, "asha-new");
  assert.equal((await c.call("PUT", "/api/app/landing-page", { slug: "asha-homes" })).status, 200);
  const page = (await c.call("GET", "/api/app/analytics/overview")).body.data.page;
  assert.deepEqual([page.type, page.slug], ["dealers", "asha-homes"]);
  const qr = await fetch(`${base}/api/public/india/dealers/asha-homes/qr.png`);
  assert.deepEqual([qr.status, qr.headers.get("content-type")], [200, "image/png"]);
  const r = await client().call("GET", "/api/public/india/dealers/asha-homes");
  assert.equal(r.body.data.listings.length, 1);
  assert.ok(!JSON.stringify(r.body).includes(c.phone));
  const lead = await client().call("POST", "/api/public/india/callback", { dealer: "asha-homes", name: "Buyer", phone: "9822222222", email: "b@test.dev", city: "Pune", consent: true });
  assert.equal(lead.status, 201);
  assert.equal((await c.call("GET", "/api/app/leads")).body.data.length, 1);
  db.prepare("UPDATE subscriptions SET ends_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?").run(c.account.id);
  assert.equal((await client().call("GET", "/api/public/india/dealers/asha-homes")).status, 404);
});

test("admin pages need a staff login; figures add up", async () => {
  const c = await signup("agent");
  for (const u of ["plans", "orders", "subscriptions", "promotions", "coupons", "partners", "partner-commissions", "lead-disputes", "sales"]) {
    assert.equal((await c.call("GET", "/api/admin/" + u)).status, 401, u);
    assert.equal((await admin("GET", "/api/admin/" + u)).status, 200, u);
  }
  const s = (await admin("GET", "/api/admin/sales?days=7")).body.data;
  const paid = db.prepare("SELECT SUM(total_paise) t, COUNT(*) n FROM orders WHERE paid_at IS NOT NULL").get();
  assert.equal(s.gross, paid.t / 100);
  assert.equal(s.orders, paid.n);
  assert.ok((await admin("GET", "/api/admin/orders?status=attention")).body.data.every((o) => o.status === "checking" || o.problem));
  assert.equal((await admin("GET", "/api/admin/overview")).status, 200);
});

test("the change keeps old packages and payments", () => {
  const old = new Database(":memory:");
  old.pragma("foreign_keys = OFF");
  const i = MIGRATIONS.findIndex((m) => m.id === "019_package_sales");
  // Same tables as a site that already ran 018.
  for (const { sql } of db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name IN ('users','user_profiles','properties','leads') ").all()) old.exec(sql.replace(/,\s*partner_ref [^,)]*(\([^)]*\))?|,\s*page_(slug|on) [^,)]*/g, ""));
  for (const t of ["leads", "user_profiles"]) for (const col of ["partner_ref", "page_slug", "page_on"]) try { old.exec(`ALTER TABLE ${t} DROP COLUMN ${col}`); } catch { /* not there */ }
  old.exec(`CREATE TABLE plans (code TEXT PRIMARY KEY, audience TEXT, name TEXT, description TEXT, price REAL, duration_days INTEGER, features TEXT, entitlements TEXT, refund_policy TEXT, active INTEGER, sort_order INTEGER);
    CREATE TABLE subscriptions (id TEXT PRIMARY KEY, user_id TEXT, plan_code TEXT, status TEXT, amount REAL, utr TEXT, entitlements TEXT, note TEXT, starts_at TEXT, ends_at TEXT, reminded_at TEXT, created_at TEXT);
    CREATE TABLE package_intents (user_id TEXT, plan_code TEXT, opened_at TEXT);
    INSERT INTO plans VALUES ('a_paid','owner','A','',499.5,30,'[]','{}','',1,1), ('b_none','agent','B','',NULL,30,'[]','{}','',1,2);
    INSERT INTO subscriptions VALUES ('s1','u1','a_paid','active',499.5,'UTR1','{}','','x','y',NULL,'2026-01-01');
    INSERT INTO package_intents VALUES ('u1','a_paid','x');`);
  MIGRATIONS[i].up(old);
  assert.deepEqual({ ...old.prepare("SELECT price_paise, price, active FROM plans WHERE code = 'a_paid'").get() }, { price_paise: 49950, price: 499.5, active: 1 });
  assert.equal(old.prepare("SELECT active FROM plans WHERE code = 'b_none'").get().active, 0);
  assert.equal(old.prepare("SELECT amount FROM subscriptions WHERE id = 's1'").get().amount, 499.5);
  assert.equal(old.prepare("SELECT COUNT(*) n FROM package_intents").get().n, 1);
  old.close();
});
