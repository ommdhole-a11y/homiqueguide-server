// Search, trust, chat, visits, alerts, WhatsApp, packages and AI fallbacks.
// Each test follows a "done when" line of the free tools plan.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-smart-"));
process.env.DATA_DIR = dataDir;
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-checks-123456";
process.env.SMS_PROVIDER = "console";
process.env.NODE_ENV = "test";
for (const k of ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "CF_ACCOUNT_ID", "OLLAMA_URL"]) delete process.env[k];
Object.assign(process.env, { WA_PHONE_ID: "1", WA_TOKEN: "t", WA_APP_SECRET: "app-secret", WA_VERIFY_TOKEN: "verify-me", WA_NUMBER: "919000000000", WA_PHOTO_WAIT_MS: "400" });

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { factProblems } = await import("../src/lib/moderation.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const bcrypt = (await import("bcryptjs")).default;
const jwt = (await import("jsonwebtoken")).default;
const sharp = (await import("sharp")).default;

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

const enquire = (slug, body) =>
  client().call("POST", `/api/public/india/properties/${slug}/enquiry`, {
    name: "Ravi Buyer",
    phone: "9811122233",
    message: "Is it available?",
    consent: true,
    ...body,
  });


const { run, resetAi, takeDaily } = await import("../src/lib/ai/router.js");
const { maskPII } = await import("../src/lib/ai/mask.js");
const { parseQuery } = await import("../src/lib/queryParser.js");

test("a big budget without a purpose means buying", () => {
  assert.equal(parseQuery("2 bhk nagpur 40 lakh tak").purpose, "sale");
  assert.equal(parseQuery("office nagpur 40 lakh tak").purpose, "");
  assert.equal(parseQuery("2 bhk nagpur 15000 tak").purpose, "rent");
});
const { smartSearch } = await import("../src/lib/search.js");
const { scanMessage } = await import("../src/lib/trust/scamPatterns.js");
const { rebuildAll, due, backup } = await import("../src/lib/jobs.js");
const { runAlerts, scoreLeads } = await import("../src/lib/alerts.js");
const { runPackages } = await import("../src/lib/plans.js");
const { chunk, answer } = await import("../src/lib/brochure.js");
const { waSent } = await import("../src/lib/whatsapp.js");
const { draftFromText, readPlace, readSize } = await import("../src/lib/waBot.js");
const m = await import("../src/lib/propertyMath.js");
const crypto = (await import("crypto")).default;

// Outside calls are faked: no test touches a real AI or WhatsApp server.
const realFetch = globalThis.fetch;
let outside = [];
let reply = () => new Response("{}", { status: 500 });
globalThis.fetch = (url, o) => {
  if (String(url).startsWith("http://127.0.0.1")) return realFetch(url, o);
  outside.push({ url: String(url), body: String(o?.body || "") });
  return Promise.resolve(reply(String(url), o));
};
beforeEach(() => { outside = []; reply = () => new Response("{}", { status: 500 }); resetAi(); delete process.env.GEMINI_API_KEY; delete process.env.GROQ_API_KEY; });
const says = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 9 } }), { status: 200 });

test("AI router: next provider on a 429, cache on repeat, masked data, null when all fail", async () => {
  process.env.GEMINI_API_KEY = "a";
  process.env.GROQ_API_KEY = "b";
  reply = (u) => (u.includes("googleapis") ? new Response("{}", { status: 429 }) : says("Hello"));
  const ask = [{ role: "user", content: "Call 98765 43210, Aadhaar 1234 5678 9012, about Baner" }];
  const r = await run("explain", ask);
  assert.equal(r.text, "Hello");
  assert.equal(r.provider, "groq");
  assert.ok(outside.every((o) => !/98765|1234 5678/.test(o.body)), "personal numbers never leave");
  const n = outside.length;
  assert.equal((await run("explain", ask)).cached, true);
  assert.equal(outside.length, n);
  reply = () => new Response("{}", { status: 500 });
  resetAi();
  assert.equal(await run("explain", [{ role: "user", content: "other" }]), null);
  assert.equal(await run("document", ask), null, "documents never go to a cloud model without consent");
  assert.ok(!outside.slice(n).some((o) => o.body.includes("Aadhaar")));
  assert.ok(!maskPII("PAN ABCDE1234F").includes("ABCDE1234F"));
  assert.equal(takeDaily("t", "me", 1).allowed, true);
  assert.equal(takeDaily("t", "me", 1).allowed, false);
});

test("search text in English, Hinglish and Hindi becomes filters", () => {
  const cases = [
    ["2 BHK for rent in Pune under 20000", { bhk: 2, purpose: "rent", city: "Pune", maxPrice: 20000 }],
    ["Nagpur 2BHK rent 15k", { bhk: 2, purpose: "rent", city: "Nagpur", maxPrice: 15000 }],
    ["Mumbai mein 3 bhk flat kharidna hai 1.5 crore tak", { bhk: 3, purpose: "sale", city: "Mumbai", maxPrice: 15000000 }],
    ["pune me 2bhk kiraye par chahiye 25 hazar tak", { bhk: 2, purpose: "rent", city: "Pune", maxPrice: 25000 }],
    ["नागपुर में 2 बीएचके किराये पर 15000 तक", { bhk: 2, purpose: "rent", city: "Nagpur", maxPrice: 15000 }],
    ["मुंबई में 1 बीएचके किराये पर", { bhk: 1, purpose: "rent", city: "Mumbai" }],
    ["plot in Nashik below 40 lakh", { category: "land", city: "Nashik", maxPrice: 4000000 }],
    ["3bhk apartment for sale in Bangalore 80 lakh", { bhk: 3, purpose: "sale", maxPrice: 8000000 }],
    ["office space on rent in Thane", { category: "commercial", purpose: "rent", city: "Thane" }],
    ["60 lakh ke andar 2 bhk Hyderabad", { bhk: 2, city: "Hyderabad", maxPrice: 6000000 }],
  ];
  for (const [q, want] of cases) {
    const got = parseQuery(q);
    for (const [k, v] of Object.entries(want)) assert.equal(got[k], v, q + " -> " + k + ": " + JSON.stringify(got));
  }
});

test("scam messages warn; ordinary messages do not", () => {
  for (const t of ["pehle 5000 token bhejo", "I am army officer, send QR", "Pay advance before visit to block the flat", "share the OTP you received", "scan this QR code to receive money"]) assert.equal(scanMessage(t).warn, true, t);
  for (const t of ["Is parking available?", "Kal 5 baje visit kar sakte hain?", "The rent is 15000 and deposit is 30000", "My father was an army officer and we want a quiet home"]) assert.equal(scanMessage(t).warn, false, t);
});

test("stamp duty: every state and union territory, found by city, state or sentence", async () => {
  const { STAMP_DUTY: sd } = await import("../src/lib/stampDuty.js");
  assert.equal(new Set(sd.regions.map((r) => r.code.split("-")[0])).size, 36);
  const names = sd.regions.flatMap((r) => r.cities);
  assert.equal(new Set(names).size, names.length, "no city twice");
  for (const r of sd.regions) for (const b of ["male", "female", "joint"]) for (const v of [2e6, 5e6, 2e7]) {
    const t = m.stampDuty(r, v, b).total / v;
    assert.ok(t > 0.02 && t < 0.15, r.code + b + v + " " + t);
  }
  const at = (place, v, b) => m.stampDuty(m.regionForCity(sd, place), v, b).total;
  assert.equal(at("Bhopal", 2000000, "male"), 250000); // 12.5%, the state's chart
  assert.equal(at("Bhopal", 2000000, "female"), 210000);
  assert.equal(at("Patna", 5000000, "male"), 550000);
  assert.equal(at("Patna", 5000000, "female"), 525000);
  assert.equal(at("Hyderabad", 5000000, "male"), 375000);
  assert.equal(at("Delhi", 5000000, "female"), 300000);
  assert.equal(at("Guwahati", 5000000, "female"), 200000);
  assert.equal(at("Goa", 6000000, "male"), 420000);
  assert.equal(m.regionForCity(sd, "Navi Mumbai").code, "MH");
  assert.equal(m.regionForCity(sd, "ranchi mein 50 lakh ke ghar ka kharcha").code, "JH");
  assert.equal(m.regionForCity(sd, "Bemetara, Chhattisgarh").code, "CG");
  assert.equal(m.regionForCity(sd, "puri jaankari do"), null);
});

test("loan and cost arithmetic", () => {
  assert.equal(Math.round(m.emi(5000000, 8.5, 20)), 43391);
  assert.ok(Math.abs(m.loanForEmi(m.emi(5000000, 8.5, 20), 8.5, 20) - 5000000) < 1);
  assert.equal(m.loanEligibility({ income: 100000, existingEmi: 10000, rate: 8.5, years: 20 }).maxEmi, 40000);
  assert.equal(m.maxLoanForPrice(3000000), 2700000);
  assert.equal(m.maxLoanForPrice(10000000), 7500000);
  const region = { male: 6, female: 5, registration: 1, registrationCap: 30000 };
  assert.equal(m.stampDuty(region, 5000000, "male").total, 330000);
  assert.equal(m.stampDuty(region, 5000000, "female").total, 280000);
  assert.equal(m.totalCost({ price: 4000000, region, underConstruction: true, affordable: true }).gst, 40000);
  assert.equal(m.totalCost({ price: 6000000, region, underConstruction: true, affordable: true }).gst, 300000);
  assert.equal(m.offerRange({ price: 100, area: 0, medianSqft: 5 }), null);
  const r = m.rentVsBuy({ price: 5000000, upfrontCosts: 350000, downPayment: 1000000, rate: 8.5, years: 20, rent: 15000 });
  assert.equal(r.better, r.buyWealth >= r.rentWealth ? "buy" : "rent");
});

test("a phone number in the description stops the submit with the reason", async () => {
  const c = await signup("owner");
  const id = (await c.call("POST", "/api/app/properties", { ...listing, description: "Bright corner flat with two balconies. Call 98765 43210 to see it any day." })).body.data.id;
  const up = await c.upload(await photo());
  await c.call("PUT", "/api/app/properties/" + id + "/media", { items: [{ kind: "image", url: up.body.data.url }] });
  const r = await c.call("POST", "/api/app/properties/" + id + "/submit");
  assert.equal(r.status, 400);
  assert.ok(r.body.missing.some((x) => x.includes("phone number")));
});

test("trust score has reasons; the same photo by another person is flagged for staff", async () => {
  const noise = () => sharp(crypto.randomBytes(12 * 9 * 3), { raw: { width: 12, height: 9, channels: 3 } }).resize(480, 360).png().toBuffer();
  const pic = await noise();
  const add = async (c) => {
    const id = (await c.call("POST", "/api/app/properties", listing)).body.data.id;
    const up = await c.upload(pic, "photo.png", "?use=listing");
    await c.call("PUT", "/api/app/properties/" + id + "/media", { items: [{ kind: "image", url: up.body.data.url }] });
    return id;
  };
  const a = await signup("owner");
  const first = await add(a);
  const t = (await a.call("GET", "/api/app/properties/" + first + "/insights")).body.data;
  assert.ok(t.trust.score > 0 && t.trust.reasons.some((r) => r.text.includes("Phone")));
  const again = await add(a);
  assert.ok(!(await a.call("GET", "/api/app/properties/" + again + "/insights")).body.data.flags.some((f) => f.code === "duplicate_photo"), "own photo may repeat");
  const b = await signup("owner");
  const copy = await add(b);
  assert.ok((await b.call("GET", "/api/app/properties/" + copy + "/insights")).body.data.flags.some((f) => f.code === "duplicate_photo"));
  assert.equal((await b.call("GET", "/api/app/properties/" + first + "/insights")).status, 404);
});

test("fair price needs five real listings, then labels and gives an offer range", async () => {
  const c = await signup("owner");
  const spot = { city: "Nashik", locality: "Gangapur Road" };
  const ps = [];
  for (const price of [5000000, 5000000, 5100000, 4900000]) ps.push(await liveListing(c, { ...spot, price, carpetArea: 1000 }));
  rebuildAll();
  let r = await client().call("GET", "/api/public/india/properties/" + ps[0].slug + "/offer");
  assert.equal(r.body.data.enough, false);
  const dear = await liveListing(c, { ...spot, price: 7000000, carpetArea: 1000 });
  rebuildAll();
  r = await client().call("GET", "/api/public/india/properties/" + dear.slug + "/offer");
  assert.equal(r.body.data.label, "high");
  assert.ok(r.body.data.offer.low < r.body.data.offer.high && r.body.data.offer.high < 7000000);
  const loc = await client().call("GET", "/api/public/india/localities/nashik/gangapur-road");
  assert.equal(loc.status, 200, JSON.stringify(loc.body));
  assert.equal(loc.body.data.properties.length, 5);
  // One feature at a time: this account has no package, so no featured place.
  assert.equal((await c.call("POST", "/api/app/properties/" + dear.id + "/feature")).status, 402);

  // Search, relevance and the saved-search alert use the same listings.
  const s = await smartSearch("2 bhk in Nashik under 60 lakh");
  assert.equal(s.total, 4);
  const buyer = await signup("buyer");
  assert.equal((await buyer.call("POST", "/api/app/searches", { filters: { city: "Nashik", bhk: 2 } })).status, 201);
  await runAlerts();
  assert.equal((await buyer.call("GET", "/api/app/notifications")).body.data.filter((n) => n.kind === "alert").length, 0, "old listings are not news");
  await liveListing(c, { ...spot, price: 5200000, carpetArea: 1000 });
  await runAlerts();
  await runAlerts();
  assert.equal((await buyer.call("GET", "/api/app/notifications")).body.data.filter((n) => n.kind === "alert").length, 1, "each match is sent once");
});

test("ten active listings turn an owner into an agent", async () => {
  const c = await signup("owner");
  for (let i = 0; i < 10; i++) await liveListing(c, { title: "Family flat number " + i + " in a quiet lane" });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM properties WHERE owner_user_id = ? AND listed_by = 'agent'").get(c.account.id).n, 10);
});

test("chat: only the two people can read it, scams warn, three flags alert staff", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const buyer = await signup("buyer");
  assert.equal((await owner.call("POST", "/api/app/chats", { propertyId: p.id, body: "hi" })).status, 400);
  const t = (await buyer.call("POST", "/api/app/chats", { propertyId: p.id, body: "Is parking available?" })).body.data.threadId;
  const stranger = await signup("buyer");
  assert.equal((await stranger.call("GET", "/api/app/chats/" + t)).status, 404);
  assert.equal((await stranger.call("POST", "/api/app/chats/" + t + "/messages", { body: "x" })).status, 404);
  for (let i = 0; i < 3; i++) assert.ok((await owner.call("POST", "/api/app/chats/" + t + "/messages", { body: "pehle 5000 token bhejo" })).body.data.warning.includes("1930"));
  const seen = (await buyer.call("GET", "/api/app/chats/" + t)).body.data;
  assert.equal(seen.messages.length, 4);
  assert.ok(seen.messages[3].warning && !seen.messages[0].warning);
  const flagged = await admin("GET", "/api/admin/flagged-users");
  assert.ok(flagged.body.data.some((u) => u.id === owner.account.id && u.messages.length === 3));
});

test("visit slots cannot be double booked; cancel frees the time", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const at = new Date(Date.now() + 2 * 864e5).toISOString();
  assert.equal((await owner.call("POST", "/api/app/properties/" + p.id + "/slots", { times: ["2020-01-01T10:00:00Z"] })).status, 400);
  assert.equal((await owner.call("POST", "/api/app/properties/" + p.id + "/slots", { times: [at] })).status, 201);
  const slot = (await client().call("GET", "/api/public/india/properties/" + p.slug + "/insights")).body.data.slots[0];
  const [a, b] = [await signup("buyer"), await signup("buyer")];
  const both = await Promise.all([a, b].map((c) => c.call("POST", "/api/app/visits/book", { propertyId: p.id, slotId: slot.id })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], JSON.stringify(both));
  const winner = both[0].status === 201 ? a : b;
  const loser = winner === a ? b : a;
  const v = (await winner.call("GET", "/api/app/my-visits")).body.data[0];
  assert.equal((await loser.call("POST", "/api/app/my-visits/" + v.id + "/cancel")).status, 404);
  assert.equal((await winner.call("POST", "/api/app/my-visits/" + v.id + "/cancel")).status, 200);
  assert.equal((await loser.call("POST", "/api/app/visits/book", { propertyId: p.id, slotId: slot.id, mode: "video" })).status, 201);
  assert.ok((await loser.call("GET", "/api/app/my-visits")).body.data[0].link.startsWith("https://"));
  await scoreLeads();
  const leads = (await owner.call("GET", "/api/app/leads")).body.data;
  assert.ok(leads.length >= 1 && leads.every((l) => typeof l.score === "string"));
});

test("reports: strangers and new accounts cannot hide a listing, three confirmed members can", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const send = (c) => c.call("POST", "/api/public/india/properties/" + p.slug + "/report", { reason: "fake_listing" });
  const state = () => db.prepare("SELECT status, moderation_status FROM properties WHERE id = ?").get(p.id);
  for (let i = 0; i < 4; i++) {
    await send(client());
    db.prepare("UPDATE property_reports SET reporter_hash = ? WHERE property_id = ? AND reporter_user_id IS NULL AND length(reporter_hash) = 32").run("h" + i, p.id);
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM property_reports WHERE property_id = ?").get(p.id).n, 4);
  assert.equal(state().status, "Active", "four anonymous reports only go to staff");
  const report = async (age) => {
    const m = await signup("buyer");
    db.prepare("UPDATE users SET email_verified = 1, created_at = datetime('now', ?) WHERE id = ?").run(age, m.account.id);
    resetRateLimits();
    assert.equal((await send(m)).status, 201);
    db.prepare("UPDATE property_reports SET reporter_hash = ? WHERE property_id = ? AND reporter_user_id = ?").run("m" + m.account.id, p.id, m.account.id);
  };
  for (let i = 0; i < 3; i++) await report("-1 hour");
  assert.equal(state().status, "Active", "accounts made today do not count");
  await report("-30 days");
  await report("-30 days");
  assert.equal(state().status, "Active");
  await report("-30 days");
  assert.deepEqual(state(), { status: "Draft", moderation_status: "pending" });
});

const hook = (msg, secret = "app-secret") => {
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [msg] } }] }] });
  return realFetch(base + "/api/public/whatsapp", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex") }, body: raw });
};
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));

test("WhatsApp: signature, phone check from the same number only, once, and the free limit", async () => {
  reply = () => new Response("{}", { status: 200 });
  assert.equal((await hook({ id: "bad", from: "919811100000", type: "text", text: { body: "hi" } }, "wrong")).status, 403);
  const ok = await realFetch(base + "/api/public/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=77");
  assert.equal(await ok.text(), "77");
  const c = await signup("owner");
  const verified = () => db.prepare("SELECT phone_verified v FROM users WHERE id = ?").get(c.account.id).v;
  db.prepare("UPDATE users SET phone_verified = 0 WHERE id = ?").run(c.account.id);
  const { code } = (await c.call("POST", "/api/app/phone-check")).body.data;
  const text = { body: "VERIFY-" + code };
  await hook({ id: "w1", from: "919999999999", type: "text", text });
  await wait();
  assert.equal(verified(), 0, "another number cannot verify this account");
  const from = "91" + c.phone;
  await hook({ id: "w2", from, type: "text", text });
  await wait();
  assert.equal(verified(), 1);
  db.prepare("UPDATE users SET phone_verified = 0 WHERE id = ?").run(c.account.id);
  await hook({ id: "w3", from, type: "text", text });
  await wait();
  assert.equal(verified(), 0, "a code works once");
  const exp = (await c.call("POST", "/api/app/phone-check")).body.data.code;
  db.prepare("UPDATE phone_verifications SET expires_at = '2020-01-01T00:00:00.000Z'").run();
  await hook({ id: "w4", from, type: "text", text: { body: "VERIFY-" + exp } });
  await wait();
  assert.equal(verified(), 0, "an old code does not work");

  const before = waSent();
  await hook({ id: "w5", from, type: "text", text: { body: "Pune 2BHK 90 lakh" } });
  await hook({ id: "w5", from, type: "text", text: { body: "Pune 2BHK 90 lakh" } });
  await wait();
  assert.equal(waSent(), before + 1, "one reply, repeats ignored");
  assert.equal(draftFromText("ghar kiraye par dena hai 2bhk Nagpur 15000").purpose, "rent");
  db.prepare("UPDATE wa_usage SET sent = 990").run();
  await hook({ id: "w8", from, type: "text", text: { body: "Pune 2BHK" } });
  await wait();
  assert.equal(waSent(), 990);
});

// Plays a chat: text, a button id ("#list") or a photo, and gives the replies.
function chat(from, name) {
  let n = 0;
  return async (...msgs) => {
    const start = outside.length;
    for (const m of msgs) {
      const id = `${from}-${++n}`;
      const msg = m === "photo" ? { type: "image", image: { id: "777" } } : m.startsWith("#") ? { type: "interactive", interactive: { type: "button_reply", button_reply: { id: m.slice(1) } } } : { type: "text", text: { body: m } };
      const raw = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ id, from, ...msg }] } }] }] });
      await realFetch(base + "/api/public/whatsapp", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + crypto.createHmac("sha256", "app-secret").update(raw).digest("hex") }, body: raw });
    }
    await wait(msgs.includes("photo") ? 900 : 120);
    // Photos are resized and saved first, which takes longer on a busy computer.
    for (let i = 0; msgs.includes("photo") && i < 40 && !outside.slice(start).some((o) => o.url.endsWith("/messages")); i++) await wait(150);
    return outside.slice(start).filter((o) => o.url.endsWith("/messages")).map((o) => JSON.parse(o.body));
  };
}
const bodyOf = (m) => m.text?.body || m.interactive.body.text;
const idsOf = (m) => (m.interactive?.action.buttons?.map((b) => b.reply.id) || m.interactive?.action.sections?.[0].rows.map((x) => x.id) || []);
const checkSizes = (list) => list.forEach((m) => {
  const a = m.interactive?.action;
  a?.buttons?.forEach((b) => assert.ok(b.reply.title.length <= 20 && b.reply.title));
  a?.sections?.[0].rows.forEach((x) => assert.ok(x.title.length <= 24 && (x.description || "").length <= 72));
  assert.ok(!/[\u0900-\u097F]/.test(bodyOf(m)), "replies use Roman letters");
});

test("WhatsApp bot: search by buttons or text, one lead for the team, owner lead only when asked", async () => {
  db.prepare("DELETE FROM wa_usage").run();
  reply = () => new Response("{}", { status: 200 });
  const owner = await signup("owner");
  const p = await liveListing(owner, { price: 7100000 });
  const from = "919822200001";
  const say = chat(from, "Asha Buyer");
  const leads = () => db.prepare("SELECT * FROM leads WHERE phone = ?").all("+" + from);
  let out = await say("Hi");
  assert.equal(out.length, 1);
  assert.deepEqual(idsOf(out[0]), ["list", "find", "more"]);
  assert.equal(leads().length, 0, "a hello is not a lead");
  assert.deepEqual(idsOf((await say("#find"))[0]), ["f:sale", "f:rent", "f:project"]);
  assert.ok(idsOf((await say("#f:sale"))[0]).includes("fc:Pune"));
  assert.ok(idsOf((await say("Pune"))[0]).includes("fk:flat"));
  assert.ok(idsOf((await say("#fk:flat"))[0]).includes("fb:2"));
  assert.ok(idsOf((await say("2"))[0]).includes("fm:7500000"));
  out = await say("75 lakh");
  checkSizes(out);
  assert.ok(idsOf(out[0]).includes("x:" + p.id), bodyOf(out[0]));
  assert.equal(leads().length, 1);
  assert.match(leads()[0].message, /Kharidna, 2 BHK, Flat \/ Apartment, Pune/);
  assert.equal(leads()[0].name, "Asha Buyer");
  assert.match(leads()[0].budget, /75 lakh/);
  out = await say("#x:" + p.id);
  assert.match(bodyOf(out[0]), new RegExp(p.slug));
  assert.equal(leads().length, 1, "looking adds a line, not a lead");
  await say("#i:" + p.id);
  const mine = leads().find((l) => l.property_id === p.id);
  assert.equal(mine.owner_user_id, owner.account.id);
  const days = idsOf((await say("#v:" + p.id))[0]);
  await say("#" + days[0]);
  assert.equal(leads().length, 2, "a visit joins the same lead");
  const list = (await admin("GET", "/api/admin/leads?region=India")).body?.data || (await admin("GET", "/api/leads?region=India")).body.data;
  assert.equal(list.filter((l) => l.phone === "+" + from && l.source === "whatsapp_bot").length, 2);
  out = await say("Pune 2BHK 90 lakh");
  assert.equal(out.length, 1, "a full request is answered at once");
  assert.equal(leads().length, 2);
});

test("WhatsApp bot: a whole property with photos goes to review, with an account for the sender", async () => {
  const jpg = await photo();
  reply = (u) => (u.endsWith("/777") ? new Response(JSON.stringify({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg", file_size: 900 })) : u.includes("fbsbx") ? new Response(jpg) : new Response("{}", { status: 200 }));
  assert.deepEqual(readPlace("Baner, Pune"), { city: "Pune", locality: "Baner" });
  assert.deepEqual(readPlace("Pratap Nagar Nagpur"), { city: "Nagpur", locality: "Pratap Nagar" });
  assert.equal(readSize("2 guntha").n, 2178);
  assert.equal(readSize("120 gaj").unit, "sqyd");
  const from = "919822200002";
  const say = chat(from, "Rahul");
  const step = async (m, want) => {
    const out = await say(m);
    checkSizes(out);
    assert.equal(out.length, 1, m + ": one reply");
    assert.match(bodyOf(out[0]) + idsOf(out[0]).join(), want, m);
  };
  await step("#list", /l:sale/);
  await step("#l:sale", /lk:flat/);
  await step("#lk:flat", /lb:2/);
  await step("#lb:2", /Area aur city/);
  await step("Pratap Nagar", /kis city/);
  await step("Nagpur", /Price aur size/);
  await step("65", /samajh nahi/);
  await step("65 lack 950sqfit", /lf:semi/);
  await step("#lf:semi", /photos yahin/);
  await step("#done", /koi photo nahi/);
  const burst = await say("photo", "photo", "photo");
  assert.equal(burst.length, 1, "three photos, one reply");
  assert.match(bodyOf(burst[0]), /3 photo mil gayi[^]*naam aur email/, "goes on by itself");
  await step("Rahul Sharma", /Sahi email/);
  await step("Rahul Sharma, rahul.wa@test.dev", /Confirm dabane/);
  await step("#edit", /e:price/);
  await step("#e:price", /Price aur size/);
  await step("70 lakh 950 sqft", /70 lakh/);
  assert.equal(db.prepare("SELECT 1 FROM users WHERE phone = ?").get("+" + from), undefined, "no account before Confirm");
  await step("#ok", /upload ho gayi/);
  await step("#ok", /swagat/);
  const u = db.prepare("SELECT * FROM users WHERE phone = ?").get("+" + from);
  assert.equal(u.phone_verified, 1);
  const rows = db.prepare("SELECT * FROM properties WHERE owner_user_id = ?").all(u.id);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].moderation_status, rows[0].price, rows[0].locality, rows[0].city, rows[0].bhk, rows[0].carpet_area], ["pending", 7000000, "Pratap Nagar", "Nagpur", 2, 950]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM property_media WHERE property_id = ?").get(rows[0].id).n, 3);
  const sell = db.prepare("SELECT * FROM leads WHERE phone = ?").all("+" + from);
  assert.equal(sell.length, 1);
  assert.equal(sell[0].interest, "selling");
  const n = outside.length;
  assert.equal((await admin("POST", "/api/admin/properties/" + rows[0].id + "/moderate", { action: "approve" })).status, 200);
  await wait();
  assert.match(outside.slice(n).map((o) => o.body).join(), /live hai/);
  // Details in one message skip the questions already answered.
  await step("Mujhe 3BHK flat rent par dena hai Pune 25000 1200 sqft", /kaunsa area/);
  await step("cancel", /band kar diya/);
});

test("WhatsApp bot: a number typed on the website but never proved does not join that account", async () => {
  const jpg = await photo();
  reply = (u) => (u.endsWith("/777") ? new Response(JSON.stringify({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg", file_size: 900 })) : u.includes("fbsbx") ? new Response(jpg) : new Response("{}", { status: 200 }));
  const fill = async (say) => say("#list", "#l:sale", "#lk:flat", "#lb:2", "Baner, Pune", "65 lakh 950 sqft", "#lf:semi", "photo");
  const count = (id) => db.prepare("SELECT COUNT(*) n FROM properties WHERE owner_user_id = ?").get(id).n;
  const row = (id) => db.prepare("SELECT phone, phone_verified v FROM users WHERE id = ?").get(id);

  // Not their account: the number is freed and they get one of their own.
  const other = await signup("owner");
  db.prepare("UPDATE users SET phone_verified = 0 WHERE id = ?").run(other.account.id);
  let say = chat("91" + other.phone, "Ravi");
  let out = await fill(say);
  assert.deepEqual(idsOf(out.at(-1)), ["lo:yes", "lo:no", "cancel"]);
  assert.ok(!bodyOf(out.at(-1)).includes(other.account.email), "the address is masked");
  checkSizes(out);
  assert.deepEqual(idsOf((await say("haan"))[0]), ["lo:yes", "lo:no", "cancel"]);
  assert.match(bodyOf((await say("#lo:no"))[0]), /naam aur email/);
  assert.equal(row(other.account.id).phone, null);
  assert.match(bodyOf((await say("Ravi Kumar, ravi.wa@test.dev"))[0]), /Confirm dabane/);
  assert.match(bodyOf((await say("#ok"))[0]), /upload ho gayi/);
  assert.equal(count(other.account.id), 0);

  // Their account: they prove the number from inside it, then go on.
  const mine = await signup("owner");
  db.prepare("UPDATE users SET phone_verified = 0 WHERE id = ?").run(mine.account.id);
  say = chat("91" + mine.phone, "Sita");
  await fill(say);
  out = await say("#lo:yes");
  checkSizes(out);
  assert.match(bodyOf(out[0]), /settings\/security/);
  assert.equal(row(mine.account.id).v, 0);
  assert.deepEqual(idsOf((await say("#lo:done"))[0]), ["lo:yes", "lo:no", "cancel"], "not proved yet");
  const { code } = (await mine.call("POST", "/api/app/phone-check")).body.data;
  await say("VERIFY-" + code);
  assert.equal(row(mine.account.id).v, 1);
  assert.match(bodyOf((await say("#lo:done"))[0]), /Confirm dabane/);
  assert.match(bodyOf((await say("#ok"))[0]), /upload ho gayi/);
  assert.equal(count(mine.account.id), 1);
});

test("WhatsApp bot: spelling mistakes, AI reading and wrong photos", async () => {
  const { fixSpelling, parseQuery } = await import("../src/lib/queryParser.js");
  for (const t of ["20 lack 1250sqft", "20 lach ,1250sqft", "20 lac 1250 sq feet", "20lakhs, 1250 sqfit", "20 laakh 1250 square feet", "20 lk 1250 sft"]) {
    const d = draftFromText(t);
    assert.deepEqual([d.price, d.carpetArea], [2000000, 1250], t);
  }
  assert.equal(draftFromText("2 karod 100 sq mtr").areaUnit, "sqm");
  assert.equal(draftFromText("1.5 caror").price, 15000000);
  assert.equal(readSize("30x40").n, 1200);
  assert.equal(readSize("30 feet road"), null);
  assert.deepEqual(readPlace("Ayodhya extension bhopaal"), { city: "Bhopal", locality: "Ayodhya Extension" });
  assert.equal(parseQuery("2 bkh falt banglore").city, "Bangalore");
  assert.equal(parseQuery("2 bkh falt banglore").bhk, 2);
  for (const t of ["Rampur", "Satna", "Nagaur", "kothi chahiye", "thanks", "large house"]) assert.equal(fixSpelling(t), t);

  process.env.GEMINI_API_KEY = "a";
  const jpg = await photo();
  let field = {}, bad = [1];
  reply = (u, o) => {
    if (u.includes("generativelanguage")) return says(JSON.stringify(String(o.body).includes("image_url") ? { bad } : field));
    if (u.endsWith("/777")) return new Response(JSON.stringify({ url: "https://lookaside.fbsbx.com/x", mime_type: "image/jpeg", file_size: 900 }));
    return u.includes("fbsbx") ? new Response(jpg) : new Response("{}", { status: 200 });
  };
  const from = "919822200003";
  const say = chat(from, "Meena");
  const last = async (...m) => bodyOf((await say(...m)).at(-1));
  await say("#list", "#l:sale", "#lk:plot", "Kolar, Bhopal");
  field = { price: 2000000, size: 1250, unit: "sqft" };
  assert.match(await last("bees laakhh ka hai barah sau pachas foot"), /photos yahin/, "AI reads what rules cannot");
  assert.match(await last("photo"), /property ki nahi lag rahi/);
  assert.match(await last("photo"), /1 photo mil gayi/, "a second try is kept");
  assert.match(await last("Meena, meena.wa@test.dev"), /Confirm dabane/);
  field = { price: 2500000 };
  assert.match(await last("daam pachees kar do"), /25 lakh/, "a correction at the summary");
  assert.match(await last("#ok"), /upload ho gayi/);
  const p = db.prepare("SELECT * FROM properties ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(p.plot_area, 1250);
  assert.match(p.review_flags, /ai_photo/, "staff see the doubt");
});

test("WhatsApp bot: thinks, remembers, uses real figures, and help works without AI", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner, { price: 6100000, city: "Nagpur", locality: "Manish Nagar", purpose: "sale" });
  const from = "919822200004";
  const say = chat(from, "Kiran");
  const last = async (...m) => (await say(...m)).at(-1);
  reply = () => new Response("{}", { status: 200 });
  // No AI: sums and help still answer.
  assert.match(bodyOf(await last("40 lakh loan ki emi kitni hogi 20 saal")), /Monthly EMI/);
  assert.match(bodyOf(await last("rera kaise check kare?")), /RERA/);
  const more = await last("#more");
  checkSizes([more]);
  assert.equal(idsOf(more).length, 10);
  for (const id of idsOf(more).filter((x) => x.startsWith("h:"))) {
    const h = await last("#" + id);
    assert.ok(bodyOf(h).length < 1000 && !bodyOf(h).endsWith("..."), id);
    checkSizes([h]);
  }
  assert.match(bodyOf(await last("owner ka number do")), /Interested/);
  assert.match(bodyOf(await last("mujhe insaan se baat karni hai")), /team/i);
  // With AI: tool calls become steps.
  process.env.GEMINI_API_KEY = "a";
  const tool = (name, args) => new Response(JSON.stringify({ choices: [{ message: { content: "", tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }));
  let next = [], asked = [];
  reply = (u, o) => {
    if (!u.includes("chat/completions")) return u.includes("generativelanguage") ? new Response("{}", { status: 500 }) : new Response("{}", { status: 200 });
    asked.push(String(o.body));
    return next.shift() || new Response("{}", { status: 500 });
  };
  next = [tool("find_property", { city: "Nagpur", kind: "flat", purpose: "sale", max_price: 7000000 })];
  assert.ok(idsOf(await last("bhai nagpur side me family ke liye kuch accha batao na")).includes("x:" + p.id));
  next = [tool("property_details", { numbers: [1] }), says("Listing mein covered parking nahi likhi. Owner se poochh lijiye. https://evil.example/x")];
  const answer = bodyOf(await last("pehle wale me parking hai kya?"));
  assert.match(answer, /Owner se/);
  assert.ok(!answer.includes("evil"), "only our own links");
  assert.ok(asked.at(-1).includes("family ke liye kuch accha"), "earlier lines are remembered");
  assert.ok(!asked.join().includes(owner.phone), "the owner's number never goes to the AI");
  const { problem } = await import("../src/lib/waBrain.js");
  assert.equal(problem("EMI lagbhag ₹34,713 hogi, 8.5% par", '{"Monthly EMI":"₹34,713","Rate":"8.5% a year"}'), "");
  assert.equal(problem("80,000 income par ₹46.09 lakh", "80 hazar salary, ₹46.09 lakh"), "");
  assert.ok(problem("Stamp duty 5% hoti hai", "Stamp duty depends on the state"));
  assert.ok(problem("Local brokers ki madad lein", ""));
  assert.equal(problem("Agent ka brokerage pehle likhit mein tay karein.", ""), "");
  for (const t of ["Property kuch minutes mein live hogi", "hum aapko zaroor update karenge", "naya ghar aate hi bata denge"]) assert.ok(problem(t, ""), t);
  assert.equal(problem("Main aapki madad kar sakta hoon. Listing free hai.", ""), "");
  next = [says("Stamp duty wahan 3% hai."), says("Stamp duty 4% hai.")];
  assert.match(bodyOf(await last("assam me stamp duty kitni hai")), /andaaza nahi/, "a made-up rate is never sent");
  next = [tool("show_property", { number: 1 })];
  assert.match(bodyOf(await last("pehla wala dikhao na kaisa hai")), new RegExp(p.slug));
  next = [says("Theek hai, visit ki request team ko bhej deta hoon."), tool("book_visit", { number: 1 })];
  assert.ok(idsOf(await last("ise kal dekhne aana hai mujhe")).some((x) => x.startsWith("d:")), "a claim without an action becomes the action");
  next = [tool("call_team", { reason: "Loan mein madad chahiye" })];
  await say("aapki service se dikkat hai, support chahiye, kya karu");
  assert.match(db.prepare("SELECT message FROM leads WHERE phone = ? AND property_id IS NULL").get("+" + from).message, /Loan mein madad|baat/);
  // A question in the middle of an upload is answered and the upload goes on.
  await say("#list", "#l:sale", "#lk:flat");
  next = [says("Haan, listing bilkul free hai.")];
  const mid = await last("iska paisa lagega kya?");
  assert.match(bodyOf(mid), /free hai[^]*BHK/);
  assert.ok(idsOf(mid).includes("lb:2"));
});

test("packages: no price means contact us, an old UTR payment still works, featured until the end, missed target is a refund", async () => {
  const c = await signup("owner");
  const buyer = await signup("buyer");
  assert.equal((await buyer.call("GET", "/api/app/packages")).status, 404, "buyers never see packages");
  await admin("PUT", "/api/admin/plans/old_boost", { audience: "owner", name: "Old Boost", durationDays: 30, price: null, features: [] });
  const plan = (await c.call("GET", "/api/app/packages")).body.data.plans.find((x) => x.code === "old_boost");
  assert.equal(plan.price, null);
  assert.equal((await c.call("POST", "/api/app/orders", { plan: plan.code, accept: true })).status, 409);
  const saved = await admin("PUT", "/api/admin/plans/" + plan.code, { ...plan, price: 999, entitlements: { featured_count: 1, target_visits: 2 } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // A payment typed in before orders existed.
  db.prepare("INSERT INTO subscriptions (id, user_id, plan_code, amount_paise, utr) VALUES ('old1', ?, 'old_boost', 99900, '123456789012')").run(c.account.id);
  const p = await liveListing(c);
  assert.equal((await c.call("POST", "/api/app/properties/" + p.id + "/feature")).status, 402, "nothing starts before staff check the money");
  assert.equal((await admin("POST", "/api/admin/subscriptions/" + "old1", { action: "approve" })).status, 200);
  assert.equal((await admin("POST", "/api/admin/subscriptions/" + "old1", { action: "approve" })).status, 409);
  assert.equal((await c.call("POST", "/api/app/properties/" + p.id + "/feature")).status, 200);
  assert.equal((await client().call("GET", "/api/public/india/properties")).body.data[0].id, p.id);
  db.prepare("UPDATE subscriptions SET ends_at = '2020-01-01T00:00:00.000Z'").run();
  runPackages();
  assert.equal(db.prepare("SELECT status FROM subscriptions WHERE id = ?").get("old1").status, "refund_due");
  assert.equal(db.prepare("SELECT featured_until f FROM properties WHERE id = ?").get(p.id).f, null);
});

test("lead CSV is scoped and safe to open in a spreadsheet", async () => {
  const c = await signup("owner");
  const p = await liveListing(c);
  assert.equal((await enquire(p.slug, { name: "=cmd|calc", message: "Hello" })).status, 201);
  const get = async (x) => { let t = ""; const f = globalThis.fetch; globalThis.fetch = async (u, o) => { const r = await realFetch(u, o); t = await r.clone().text(); return r; }; await x.call("GET", "/api/app/leads-export.csv"); globalThis.fetch = f; return t; };
  const csv = await get(c);
  assert.ok(!/(^|,)"=/m.test(csv));
  assert.equal(csv.trim().split("\r\n").length, 2);
  assert.equal((await get(await signup("owner"))).trim().split("\r\n").length, 1);
});

test("deleting my data removes personal details and signs out", async () => {
  const c = await signup("owner");
  const p = await liveListing(c);
  assert.equal((await c.call("POST", "/api/app/delete-my-data", {})).status, 400);
  const r = await c.call("POST", "/api/app/delete-my-data", { confirm: "DELETE" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const u = db.prepare("SELECT * FROM users WHERE id = ?").get(c.account.id);
  assert.ok(u.deleted_at && u.phone === null && u.name === "Deleted user");
  assert.equal((await c.call("GET", "/api/app/properties")).status, 401);
  assert.equal((await client().call("GET", "/api/public/india/properties/" + p.slug)).status, 404);
});

test("assistant and document check work without any AI key; admin pages need a login", async () => {
  const r = await client().call("POST", "/api/public/india/assistant", { messages: [{ role: "user", content: "Pune mein 2 bhk dikhao" }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.data.text);
  assert.equal((await client().call("POST", "/api/public/india/document-check", { text: "x".repeat(60), consent: true })).status, 503);
  assert.equal((await client().call("POST", "/api/public/india/document-check", { text: "x".repeat(60) })).status, 400);
  for (const u of ["usage", "plans", "rera", "flagged-users", "subscriptions", "config/bank_rates"]) {
    assert.equal((await client().call("GET", "/api/admin/" + u)).status, 401, u);
    assert.equal((await admin("GET", "/api/admin/" + u)).status, 200, u);
  }
  const w = (await admin("GET", "/api/admin/config/trust_weights")).body.data;
  assert.equal((await admin("PUT", "/api/admin/config/trust_weights", { value: { ...w, phone: 99 } })).status, 400);
});

test("RERA result, brochure answers and job times", async () => {
  const c = await signup("owner");
  const p = await liveListing(c);
  db.prepare("UPDATE properties SET rera_number = 'P52100012345' WHERE id = ?").run(p.id);
  assert.equal((await admin("POST", "/api/admin/rera/" + p.id, { status: "verified", completion: "2024-01" })).status, 200);
  assert.equal((await client().call("GET", "/api/public/india/properties/" + p.slug + "/insights")).body.data.rera.delayed, true);
  await c.call("PUT", "/api/app/properties/" + p.id, { reraNumber: "P52100099999" });
  assert.equal(db.prepare("SELECT rera_check r FROM properties WHERE id = ?").get(p.id).r, "", "a new number is not verified");
  assert.ok(chunk([{ page: 1, text: "Pool. ".repeat(400) }]).length > 1);
  db.prepare("INSERT INTO brochure_chunks (property_id, page, body) VALUES (?, 3, ?)").run(p.id, "Every 2 BHK gets one covered car parking.");
  assert.deepEqual((await answer(p, "What is the parking policy?")).pages, [3]);
  assert.equal((await answer(p, "Is there a temple?")).found, false, "it says so when the brochure has no answer");
  assert.equal(due(new Date("2026-12-21T04:00:00Z")).weekly, "2026-12-21");
  assert.equal(due(new Date("2026-12-22T19:00:00Z")).nightly, undefined);
  await backup();
  assert.equal(fs.readdirSync(path.join(dataDir, "backups")).length, 1);
});

test("WhatsApp bot: only its own number, and quiet while the owner is talking", async () => {
  const post = async (value) => {
    const start = outside.length;
    const raw = JSON.stringify({ entry: [{ changes: [{ value }] }] });
    const r = await realFetch(base + "/api/public/whatsapp", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + crypto.createHmac("sha256", "app-secret").update(raw).digest("hex") }, body: raw });
    assert.equal(r.status, 200);
    await wait(250);
    return outside.slice(start).filter((o) => o.url.endsWith("/messages")).length;
  };
  let n = 0;
  const said = (body, id = "1") => ({ metadata: { phone_number_id: id }, messages: [{ id: `own-${++n}`, from: "919811100099", type: "text", text: { body } }] });
  assert.equal(await post(said("hi", "2")), 0, "another number of the app");
  assert.equal(await post(said("hi")), 1);
  assert.equal(await post({ metadata: { phone_number_id: "1" }, message_echoes: [{ id: "e1", to: "919811100099", type: "text", text: { body: "Main call karta hoon" } }] }), 0);
  assert.equal(await post(said("hi")), 0, "the owner is talking");
  db.prepare("UPDATE wa_contacts SET human_until = ? WHERE phone = ?").run(new Date(Date.now() + 10 * 3600e3).toISOString(), "+919811100099");
  assert.equal(await post(said("kal milte hain")), 0, "still the owner's chat");
  assert.equal(await post(said("Hi")), 1, "a new hi after an hour brings the bot back");
  db.prepare("UPDATE wa_contacts SET human_until = ? WHERE phone = ?").run(new Date(Date.now() + 12 * 3600e3).toISOString(), "+919811100099");
  assert.equal(await post(said("menu")), 1, "menu brings the bot back");
  assert.equal(await post(said("hi")), 1);
});

// ------------------------------------------------ places, map, approvals, profile photo

test("cities, areas, approvals by city and the visitor's place", async () => {
  const c = client();
  const get = async (u) => (await c.call("GET", `/api/public${u}`)).body.data;
  assert.equal((await get("/india/places/cities?q=bengal"))[0].name, "Bangalore");
  assert.equal((await get("/india/places/areas?q=dattawadi&city=Nagpur"))[0].pincode, "440023");
  const a = await get("/india/places/approvals?city=Nagpur");
  assert.equal(a.rera, "MahaRERA");
  assert.ok(a.options.some((o) => o.id === "nmrda"));
  assert.ok(!(await get("/india/places/approvals?city=Bhopal")).options.some((o) => o.id === "nmrda"));
  assert.equal((await get("/india/places/where?lat=21.15&lon=79.05")).slug, "nagpur");
  const { bigCityNear, cityBySlug } = await import("../src/lib/geo.js");
  assert.equal(bigCityNear(cityBySlug("pandhurna")).slug, "nagpur");
  assert.equal(bigCityNear(cityBySlug("bhopal")).slug, "bhopal");
  assert.equal(await get("/india/places/where"), null); // a local address has no city
  assert.equal((await c.call("GET", "/api/public/india/nearby")).status, 400);
});

test("a listing keeps its approvals, state and tenants, and shows up near its city only", async () => {
  const id = "near1";
  const { readFields } = await import("../src/lib/listingWrite.js");
  const { v, errors } = readFields({ purpose: "rent", category: "residential", type: "Apartment", bhk: 2, city: "Nagpur", locality: "Dattawadi", price: 15000, preferredTenants: "girls", approvals: ["nmrda", "made-up"] });
  assert.deepEqual(errors, {});
  assert.equal(v.state, "Maharashtra");
  assert.equal(v.approvals, '["nmrda"]');
  assert.equal(v.preferred_tenants, "girls");
  db.prepare("INSERT INTO properties (id, title, location, city, state, locality, price, type, purpose, category, status, region, slug, approvals, moderation_status) VALUES (?, 'Flat', 'x', 'Nagpur', 'Maharashtra', 'Dattawadi', 15000, 'Apartment', 'rent', 'residential', 'Active', 'India', 'near-1', ?, 'approved')").run(id, v.approvals);
  const c = client();
  const near = (await c.call("GET", "/api/public/india/nearby?city=nagpur&km=40&show=rent")).body.data;
  const hit = near.items.find((p) => p.id === id);
  assert.ok(hit.distanceKm < 10);
  assert.equal(hit.point.approx, true);
  assert.equal(hit.approvals[0].short, "NMRDA");
  assert.ok(!(await c.call("GET", "/api/public/india/nearby?city=pune&km=40")).body.data.items.some((p) => p.id === id));
  db.prepare("DELETE FROM properties WHERE id = ?").run(id);
});

test("a sale at a rent-like price or a title with another BHK is sent back to the lister", async () => {
  const flat = { title: "3 BHK flat in Bhopal", purpose: "sale", price: 4500000, bhk: 3 };
  assert.deepEqual(factProblems(flat), []);
  assert.match(factProblems({ ...flat, price: 10000 })[0], /price/i);
  assert.match(factProblems({ ...flat, bhk: 2 })[0], /3 BHK but the details say 2 BHK/);
  assert.deepEqual(factProblems({ ...flat, purpose: "rent", price: 10000 }), []);
  assert.deepEqual(factProblems({ title: "2.5 BHK flat in Pune", purpose: "sale", price: 9e6, bhk: 2.5 }), []);
  assert.deepEqual(factProblems({ title: "Plot for sale in Nagpur", purpose: "sale", price: 2e6, bhk: null }), []);
});

// These two used to read everything again for each area and held up every other
// request for 12 to 20 seconds.
test("the area list and the map points stay quick with many areas", async () => {
  const ins = db.prepare("INSERT INTO properties (id, title, location, city, state, locality, price, type, purpose, category, bhk, status, region, slug, moderation_status) VALUES (?, 'Flat', 'x', 'Pune', 'Maharashtra', ?, 15000, 'Apartment', ?, 'residential', ?, 'Active', 'India', ?, 'approved')");
  const ids = [];
  for (let i = 0; i < 400; i++) {
    const id = `many-${i}`;
    ids.push(id);
    ins.run(id, i % 2 ? `Test Area ${i >> 1}` : `test area ${i >> 1}`, i % 2 ? "rent" : "sale", 1 + (i % 3), id);
  }
  try {
    const pub = client();
    let t = Date.now();
    const list = await pub.call("GET", "/api/public/india/localities");
    assert.ok(Date.now() - t < 1500, `area list took ${Date.now() - t} ms`);
    const area = list.body.data.find((l) => l.slug === "test-area-7");
    assert.equal(area.listings, 2);
    const page = await pub.call("GET", "/api/public/india/localities/pune/test-area-7");
    assert.deepEqual(area.combos, page.body.data.combos);
    assert.equal(area.combos.length, 2);
    t = Date.now();
    const all = await pub.call("GET", "/api/public/India/properties");
    assert.ok(Date.now() - t < 3000, `listings took ${Date.now() - t} ms`);
    assert.ok(all.body.data.filter((p) => p.id.startsWith("many-")).every((p) => p.point?.lat));
  } finally {
    for (const id of ids) db.prepare("DELETE FROM properties WHERE id = ?").run(id);
  }
});
