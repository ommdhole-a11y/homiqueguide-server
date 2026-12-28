// End-to-end tests for Phases 2-9: organizations, listings and moderation,
// lead ownership (IDOR), CRM, visits and follow-ups, developer and channel
// partner flows, notifications, analytics and admin tools.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-platform-"));
process.env.DATA_DIR = dataDir;
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-checks-123456";
process.env.SMS_PROVIDER = "console";
process.env.NODE_ENV = "test";

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const { runReminders } = await import("../src/lib/notify.js");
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

// ---------------------------------------------------------------- Phase 2

test("company signup creates an organization the account owns", async () => {
  const dev = await signup("developer", { company: "Skyline Builders" });
  assert.equal(dev.account.organizations.length, 1);
  assert.equal(dev.account.organizations[0].role, "owner");
  assert.equal(dev.account.organizations[0].name, "Skyline Builders");
});

test("dashboard writes need the client header and a session", async () => {
  const c = await signup("owner");
  const noHeader = await fetch(`${base}/api/app/properties`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(noHeader.status, 403);
  const anon = await client().call("GET", "/api/app/properties");
  assert.equal(anon.status, 401);
  assert.equal((await c.call("GET", "/api/app/properties")).status, 200);
});

test("roles can be added and switched; company roles cannot be self-assigned", async () => {
  const c = await signup("buyer");
  assert.equal((await c.call("POST", "/api/app/roles", { role: "agency" })).status, 400);
  const r = await c.call("POST", "/api/app/roles", { role: "owner" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.roles.sort(), ["buyer", "owner"]);
  assert.equal(r.body.data.activeRole, "owner");
  assert.equal((await c.call("PATCH", "/api/app/active-role", { role: "developer" })).status, 400);
});

// ---------------------------------------------------------------- Phase 3

test("listing flow: draft, missing details, submit, approve, public page with photos", async () => {
  const owner = await signup("owner");
  const created = await owner.call("POST", "/api/app/properties", listing);
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.state, "draft");

  const early = await owner.call("POST", `/api/app/properties/${id}/submit`);
  assert.equal(early.status, 400);
  assert.ok(early.body.missing.includes("At least one photo"));

  const bad = await owner.upload(Buffer.from("<svg onload=alert(1)>"), "x.svg");
  assert.equal(bad.status, 400, "non-images are rejected by content");

  const p = await liveListing(owner);
  assert.equal(p.state, "live");
  const pub = await client().call("GET", `/api/public/india/properties/${p.slug}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.data.images.length, 1);
  assert.equal(pub.body.data.ownerListing, true);
  assert.equal(pub.body.data.address, undefined, "full address is not public");

  const notes = await owner.call("GET", "/api/app/notifications");
  assert.ok(notes.body.data.some((n) => n.kind === "property_moderation" && n.title === "Your listing is live"));
});

test("another user cannot read or edit someone else's listing (404)", async () => {
  const a = await signup("owner");
  const b = await signup("owner");
  const p = (await a.call("POST", "/api/app/properties", listing)).body.data;
  assert.equal((await b.call("GET", `/api/app/properties/${p.id}`)).status, 404);
  assert.equal((await b.call("PUT", `/api/app/properties/${p.id}`, { title: "Hacked title here" })).status, 404);
  assert.equal((await b.call("DELETE", `/api/app/properties/${p.id}`)).status, 404);
  assert.equal((await b.call("GET", "/api/app/properties")).body.total, 0);
});

test("editing a live listing hides it until it is approved again", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const edit = await owner.call("PUT", `/api/app/properties/${p.id}`, { price: 9000000 });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.wentBackToDraft, true);
  assert.equal((await client().call("GET", `/api/public/india/properties/${p.slug}`)).status, 404);
});

test("admin can request changes with a reason; pause, resume, duplicate and soft delete work", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  assert.equal((await owner.call("POST", `/api/app/properties/${p.id}/pause`)).body.data.state, "paused");
  assert.equal((await client().call("GET", `/api/public/india/properties/${p.slug}`)).status, 404);
  assert.equal((await owner.call("POST", `/api/app/properties/${p.id}/resume`)).body.data.state, "live");
  const dup = await owner.call("POST", `/api/app/properties/${p.id}/duplicate`);
  assert.equal(dup.status, 201);
  assert.equal(dup.body.data.state, "draft");
  assert.equal(dup.body.data.images.length, 1);
  assert.equal((await owner.call("DELETE", `/api/app/properties/${dup.body.data.id}`)).status, 200);
  assert.equal((await owner.call("GET", `/api/app/properties/${dup.body.data.id}`)).status, 404);

  const second = (await owner.call("POST", "/api/app/properties", listing)).body.data;
  const up = await owner.upload(await photo());
  await owner.call("PUT", `/api/app/properties/${second.id}/media`, { items: [{ kind: "image", url: up.body.data.url }] });
  await owner.call("POST", `/api/app/properties/${second.id}/submit`);
  assert.equal((await admin("POST", `/api/admin/properties/${second.id}/moderate`, { action: "changes" })).status, 400, "reason required");
  assert.equal((await admin("POST", `/api/admin/properties/${second.id}/moderate`, { action: "changes", note: "Add a living room photo" })).status, 200);
  const after = (await owner.call("GET", `/api/app/properties/${second.id}`)).body.data;
  assert.equal(after.state, "changes_requested");
  assert.equal(after.moderationNote, "Add a living room photo");
});

// ---------------------------------------------------------------- Phase 4

test("enquiry goes to the listing owner only; Broker B cannot read Broker A's lead", async () => {
  const brokerA = await signup("broker");
  const brokerB = await signup("broker");
  const p = await liveListing(brokerA);

  const sent = await enquire(p.slug, { phone: "9822200011" });
  assert.equal(sent.status, 201);

  const listA = await brokerA.call("GET", "/api/app/leads");
  assert.equal(listA.body.total, 1);
  const lead = listA.body.data[0];
  assert.equal(lead.propertyId, p.id);

  assert.equal((await brokerB.call("GET", "/api/app/leads")).body.total, 0);
  assert.equal((await brokerB.call("GET", `/api/app/leads/${lead.id}`)).status, 404);
  assert.equal((await brokerB.call("PATCH", `/api/app/leads/${lead.id}`, { stage: "lost" })).status, 404);
  assert.equal((await brokerB.call("POST", `/api/app/leads/${lead.id}/notes`, { body: "x" })).status, 404);
  assert.equal((await brokerB.call("POST", `/api/app/leads/${lead.id}/visits`, { scheduledAt: new Date(Date.now() + 864e5).toISOString() })).status, 404);

  // Duplicate within 30 days merges into the same lead.
  await enquire(p.slug, { phone: "9822200011", message: "Second try" });
  const again = await brokerA.call("GET", "/api/app/leads");
  assert.equal(again.body.total, 1);
  const detail = await brokerA.call("GET", `/api/app/leads/${lead.id}`);
  assert.ok(detail.body.data.activities.some((a) => a.kind === "duplicate"));
});

test("enquiry validation, consent and honeypot", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const bad = await enquire(p.slug, { phone: "123", consent: false });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.phone && bad.body.fields.consent);
  const bot = await enquire(p.slug, { website: "spam.example" });
  assert.equal(bot.status, 201);
  assert.equal((await owner.call("GET", "/api/app/leads")).body.total, 0, "honeypot creates no lead");
});

test("CRM: stage, notes, visits, follow-ups and reminders", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  await enquire(p.slug, { phone: "9833300022" });
  const lead = (await owner.call("GET", "/api/app/leads")).body.data[0];

  await owner.call("POST", `/api/app/leads/${lead.id}/notes`, { kind: "call", body: "Called, wants a visit" });
  let d = (await owner.call("GET", `/api/app/leads/${lead.id}`)).body.data;
  assert.equal(d.stage, "contacted", "a call moves a new lead to contacted");

  const at = new Date(Date.now() + 3600_000).toISOString();
  assert.equal((await owner.call("POST", `/api/app/leads/${lead.id}/visits`, { scheduledAt: at })).status, 201);
  d = (await owner.call("GET", `/api/app/leads/${lead.id}`)).body.data;
  assert.equal(d.stage, "visit_scheduled");
  const visits = (await owner.call("GET", "/api/app/visits")).body.data;
  assert.equal(visits.length, 1);
  assert.equal((await owner.call("PATCH", `/api/app/visits/${visits[0].id}`, { status: "completed", outcome: "Liked it" })).status, 200);
  assert.equal((await owner.call("GET", `/api/app/leads/${lead.id}`)).body.data.stage, "visit_done");

  const due = new Date(Date.now() - 60_000).toISOString();
  await owner.call("POST", `/api/app/leads/${lead.id}/follow-ups`, { dueAt: due, note: "Share price sheet" });
  const today = await owner.call("GET", `/api/app/follow-ups?bucket=today&tzOffset=0`);
  const overdue = await owner.call("GET", `/api/app/follow-ups?bucket=overdue&tzOffset=0`);
  assert.equal(today.body.data.length + overdue.body.data.length, 1);
  runReminders();
  const notes = (await owner.call("GET", "/api/app/notifications")).body.data;
  assert.ok(notes.some((n) => n.kind === "followup_due"));
  const fu = [...today.body.data, ...overdue.body.data][0];
  assert.equal((await owner.call("PATCH", `/api/app/follow-ups/${fu.id}`, { done: true })).status, 200);
  assert.equal((await owner.call("GET", `/api/app/follow-ups?bucket=done`)).body.data.length, 1);

  const board = await owner.call("GET", "/api/app/leads/board");
  assert.equal(board.body.data.find((c) => c.stage === "visit_done").leads.length, 1);
});

test("signed-in buyer sees their enquiry and can save listings", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const buyer = await signup("buyer");
  const r = await buyer.call("POST", `/api/public/india/properties/${p.slug}/enquiry`, { name: "Me", phone: buyer.phone, consent: true });
  assert.equal(r.status, 201);
  const enq = await buyer.call("GET", "/api/app/enquiries");
  assert.equal(enq.body.data.length, 1);
  assert.equal(enq.body.data[0].property.slug, p.slug);
  assert.equal(enq.body.data[0].phone, undefined, "buyer view has no owner details");
  assert.equal((await buyer.call("POST", "/api/app/saved", { propertyId: p.id })).status, 201);
  assert.equal((await buyer.call("GET", "/api/app/saved")).body.data.length, 1);
  assert.equal((await buyer.call("GET", `/api/app/leads/${enq.body.data[0].id}`)).status, 404, "buyer cannot open the CRM lead");
});

// ---------------------------------------------------------------- Phase 2 + 7: agency teams

test("agency: invites, round-robin routing, member visibility and removal", async () => {
  const agency = await signup("agency", { company: "Prime Realty" });
  const orgId = agency.account.organizations[0].id;
  const a1 = await signup("agent", { name: "Agent One" });
  const a2 = await signup("agent", { name: "Agent Two" });
  const outsider = await signup("agent");

  const links = [];
  for (const a of [a1, a2]) {
    const inv = await agency.call("POST", `/api/app/organizations/${orgId}/invitations`, { email: a.account.email, role: "agent" });
    assert.equal(inv.status, 201);
    links.push(inv.body.data.link.split("/invite/")[1]);
  }
  assert.equal((await outsider.call("POST", `/api/app/invitations/${links[0]}/accept`)).status, 403, "invite is bound to its email");
  assert.equal((await a1.call("POST", `/api/app/invitations/${links[0]}/accept`)).status, 200);
  assert.equal((await a2.call("POST", `/api/app/invitations/${links[1]}/accept`)).status, 200);
  assert.equal((await a1.call("POST", `/api/app/invitations/${links[0]}/accept`)).status, 404, "invite is single-use");

  // Agents cannot change company settings.
  assert.equal((await a1.call("PATCH", `/api/app/organizations/${orgId}`, { leadRouting: "manual" })).status, 403);
  assert.equal((await agency.call("PATCH", `/api/app/organizations/${orgId}`, { leadRouting: "round_robin" })).status, 200);

  const p = await liveListing(agency, { organizationId: orgId });
  await enquire(p.slug, { phone: "9844400001" });
  await enquire(p.slug, { phone: "9844400002" });

  const l1 = (await a1.call("GET", "/api/app/leads")).body;
  const l2 = (await a2.call("GET", "/api/app/leads")).body;
  assert.equal(l1.total, 1, "round robin gives each agent one lead");
  assert.equal(l2.total, 1);
  assert.notEqual(l1.data[0].id, l2.data[0].id);
  assert.equal((await a1.call("GET", `/api/app/leads/${l2.data[0].id}`)).status, 404, "agents see only their own leads");
  assert.equal((await agency.call("GET", "/api/app/leads")).body.total, 2, "company owner sees all");
  assert.equal((await outsider.call("GET", "/api/app/leads")).body.total, 0);

  // Agent cannot reassign; owner can.
  assert.equal((await a1.call("POST", `/api/app/leads/${l1.data[0].id}/assign`, { userId: a1.account.id })).status, 403);
  assert.equal((await agency.call("POST", `/api/app/leads/${l2.data[0].id}/assign`, { userId: outsider.account.id })).status, 400, "only members can be assigned");

  const perf = await agency.call("GET", `/api/app/organizations/${orgId}/performance`);
  assert.equal(perf.status, 200);
  assert.equal(perf.body.data.members.find((m) => m.id === a1.account.id).leads, 1);
  assert.equal((await a1.call("GET", `/api/app/organizations/${orgId}/performance`)).status, 403);

  // Removing an agent unassigns their leads and ends their access.
  assert.equal((await agency.call("DELETE", `/api/app/organizations/${orgId}/members/${a1.account.id}`)).status, 200);
  assert.equal((await a1.call("GET", "/api/app/leads")).body.total, 0);
  assert.equal((await a1.call("GET", `/api/app/organizations/${orgId}`)).status, 404);
  const unassigned = await agency.call("GET", "/api/app/leads?assigned=unassigned");
  assert.equal(unassigned.body.total, 1);
  assert.equal((await agency.call("DELETE", `/api/app/organizations/${orgId}/members/${agency.account.id}`)).status, 403, "owner cannot be removed");
});

test("deal and brokerage are tracked for the agency", async () => {
  const agency = await signup("agency");
  const orgId = agency.account.organizations[0].id;
  const p = await liveListing(agency, { organizationId: orgId });
  await enquire(p.slug, { phone: "9855500001" });
  const lead = (await agency.call("GET", "/api/app/leads")).body.data[0];
  assert.equal((await agency.call("POST", `/api/app/leads/${lead.id}/deal`, { dealValue: 8000000, brokerage: 160000 })).status, 200);
  const deals = await agency.call("GET", `/api/app/organizations/${orgId}/deals`);
  assert.equal(deals.body.data.totals.brokerage, 160000);
  assert.equal((await agency.call("GET", `/api/app/leads/${lead.id}`)).body.data.stage, "won");
});

// ---------------------------------------------------------------- Phase 8

test("developer, channel partner, booking and commission", async () => {
  const dev = await signup("developer", { company: "Skyline" });
  const orgId = dev.account.organizations[0].id;
  const partner = await signup("channel_partner");
  const stranger = await signup("channel_partner");
  const buyer = await signup("buyer");

  const proj = await dev.call("POST", `/api/app/organizations/${orgId}/projects`, {
    name: "Skyline Heights",
    city: "Pune",
    priceFrom: 6000000,
    priceTo: 12000000,
    partnerCommissionPct: 2,
  });
  assert.equal(proj.status, 201);
  const projectId = proj.body.data.id;
  const units = await dev.call("POST", `/api/app/projects/${projectId}/units/bulk`, { tower: "A", fromFloor: 1, toFloor: 3, unitsPerFloor: 2, bhk: 2, carpetArea: 900, price: 7000000 });
  assert.equal(units.body.data.added, 6);

  assert.equal((await dev.call("POST", `/api/app/organizations/${orgId}/partners`, { identifier: buyer.account.email })).status, 404, "only partner accounts");
  assert.equal((await dev.call("POST", `/api/app/organizations/${orgId}/partners`, { identifier: partner.account.email })).status, 201);

  const devs = await partner.call("GET", "/api/app/partner/developers");
  assert.equal(devs.body.data[0].projects[0].id, projectId);

  assert.equal((await stranger.call("POST", "/api/app/partner/leads", { projectId, name: "Kiran", phone: "9866600001" })).status, 400);
  const reg = await partner.call("POST", "/api/app/partner/leads", { projectId, name: "Kiran", phone: "9866600001" });
  assert.equal(reg.status, 201);
  assert.equal((await partner.call("POST", "/api/app/partner/leads", { projectId, name: "Kiran", phone: "9866600001" })).status, 409, "first registration wins");

  const devLeads = (await dev.call("GET", "/api/app/leads")).body;
  assert.equal(devLeads.total, 1);
  assert.equal(devLeads.data[0].fromPartner, true);

  const unitList = (await dev.call("GET", `/api/app/projects/${projectId}/units`)).body.data;
  const book = await dev.call("POST", `/api/app/projects/${projectId}/bookings`, { unitId: unitList[0].id, leadId: reg.body.data.id, amount: 7000000 });
  assert.equal(book.status, 201);
  assert.equal((await dev.call("POST", `/api/app/projects/${projectId}/bookings`, { unitId: unitList[0].id, buyerName: "X", amount: 1 })).status, 409, "unit already booked");

  const comm = await partner.call("GET", "/api/app/partner/commissions");
  assert.equal(comm.body.data.commissions.length, 1);
  assert.equal(comm.body.data.commissions[0].amount, 140000);
  assert.equal(comm.body.data.totals.pending, 140000);

  const devComm = (await dev.call("GET", `/api/app/organizations/${orgId}/commissions`)).body.data;
  assert.equal((await dev.call("PATCH", `/api/app/organizations/${orgId}/commissions/${devComm[0].id}`, { status: "paid" })).status, 200);
  assert.equal((await partner.call("GET", "/api/app/partner/commissions")).body.data.totals.paid, 140000);

  // The partner cannot open the developer's projects or units directly.
  assert.equal((await partner.call("GET", `/api/app/projects/${projectId}/units`)).status, 404);
  assert.equal((await partner.call("GET", `/api/app/leads/${reg.body.data.id}`)).status, 200, "partner sees the lead they registered");

  const ov = (await dev.call("GET", "/api/app/analytics/overview")).body.data;
  assert.equal(ov.developer.projects, 1);
  assert.equal(ov.developer.bookings.n, 1);
});

// ---------------------------------------------------------------- Phase 6 + 9

test("analytics overview counts real rows", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  await client().call("POST", `/api/public/india/properties/${p.slug}/view`);
  await client().call("POST", `/api/public/india/properties/${p.slug}/view`);
  await enquire(p.slug, { phone: "9877700001" });
  const ov = (await owner.call("GET", "/api/app/analytics/overview")).body.data;
  assert.equal(ov.listings.live, 1);
  assert.equal(ov.listings.views, 1, "same visitor counts once a day");
  assert.equal(ov.leads.total, 1);
  assert.equal(ov.series.at(-1).leads, 1);
});

test("admin: verification, reports, suspension and audit log", async () => {
  const agent = await signup("agent");
  const v = await agent.call("POST", "/api/app/verification", { reraNumber: "P52100012345", reraState: "Maharashtra" });
  assert.equal(v.status, 201);
  assert.equal((await agent.call("POST", "/api/app/verification", { reraNumber: "P52100012345" })).status, 409);
  const list = await admin("GET", "/api/admin/verifications");
  const req = list.body.data.find((r) => r.user_id === agent.account.id);
  assert.equal((await admin("POST", `/api/admin/verifications/${req.id}`, { action: "approve" })).status, 200);
  assert.equal((await agent.call("GET", "/api/account/me")).body.data.verified, true);

  const owner = await signup("owner");
  const p = await liveListing(owner);
  assert.equal((await client().call("POST", `/api/public/india/properties/${p.slug}/report`, { reason: "already_sold" })).status, 201);
  const reports = await admin("GET", "/api/admin/reports");
  assert.ok(reports.body.data.some((r) => r.property_id === p.id));

  assert.equal((await admin("PATCH", `/api/admin/users/${owner.account.id}`, { status: "suspended" })).status, 200);
  assert.equal((await owner.call("GET", "/api/account/me")).status, 401, "suspension ends sessions");
  assert.equal((await client().call("GET", `/api/public/india/properties/${p.slug}`)).status, 404, "suspended owner's listing is hidden");

  const auditRows = await admin("GET", "/api/admin/audit?action=user.");
  assert.ok(auditRows.body.data.some((a) => a.action === "user.suspended" && a.entity_id === owner.account.id));
  assert.equal((await owner.call("GET", "/api/admin/overview")).status, 401, "public accounts cannot use admin routes");
});

// ---------------------------------------------------------------- listing form v2

test("listing photos go to dated folders, keep their shape, and private files stay flat", async () => {
  const owner = await signup("owner");
  const tall = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: "#123456" } }).jpeg().toBuffer();
  const up = await owner.upload(tall, "tall.jpg", "?use=listing");
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.match(up.body.data.url, /^\/uploads\/properties\/\d{4}\/\d{2}\/[A-Za-z0-9_-]+\.webp$/);
  // Not cropped: portrait stays portrait, scaled so the long side is 1920.
  assert.equal(up.body.data.width, 1440);
  assert.equal(up.body.data.height, 1920);
  const key = up.body.data.url.slice("/uploads/".length);
  for (const w of ["", "-640", "-1080"]) assert.ok(fs.existsSync(path.join(dataDir, "uploads", key.replace(".webp", `${w}.webp`))));
  assert.ok(db.prepare("SELECT 1 FROM media_files WHERE key = ?").get(key));
  const thumb = await sharp(path.join(dataDir, "uploads", key.replace(".webp", "-640.webp"))).metadata();
  assert.deepEqual([thumb.width, thumb.height], [480, 640]);

  const doc = await owner.upload(await photo(), "id.png");
  assert.match(doc.body.data.url, /^\/uploads\/[A-Za-z0-9_-]+\.webp$/, "verification papers are not put in public storage");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM media_files WHERE key LIKE '%' || ?").get(doc.body.data.url.slice(9)).n, 0);

  const created = await owner.call("POST", "/api/app/properties", listing);
  const media = await owner.call("PUT", `/api/app/properties/${created.body.data.id}/media`, {
    items: [{ kind: "image", url: up.body.data.url }, { kind: "document", url: doc.body.data.url }],
  });
  assert.equal(media.status, 200, JSON.stringify(media.body));
  assert.equal(media.body.data.coverUrl, up.body.data.url);
  const docInPublic = await owner.call("PUT", `/api/app/properties/${created.body.data.id}/media`, { items: [{ kind: "document", url: up.body.data.url }] });
  assert.equal(docInPublic.status, 400, "documents cannot point at public storage");
});

test("new project listings need status and unit types; ranges are checked", async () => {
  const dev = await signup("developer", { company: "Nova Homes" });
  const project = {
    title: "Nova Heights new launch in Hinjewadi",
    purpose: "project",
    category: "residential",
    type: "Apartment",
    city: "Pune",
    locality: "Hinjewadi",
    price: 6500000,
    priceMax: 5000000,
    description: "Three towers with a clubhouse, pool and large green spaces close to the IT park.",
    organizationId: dev.account.organizations[0].id,
  };
  const bad = await dev.call("POST", "/api/app/properties", project);
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.priceMax);

  const ok = await dev.call("POST", "/api/app/properties", { ...project, priceMax: 12000000, deposit: 50000, bhk: 3 });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const id = ok.body.data.id;
  assert.equal(ok.body.data.purpose, "project");
  assert.equal(ok.body.data.deposit, null, "rent-only fields are cleared");
  assert.equal(ok.body.data.bhk, null, "a project offers several unit types instead of one BHK");
  assert.doesNotMatch(ok.body.data.slug, /bhk/);

  const up = await dev.upload(await photo(), "p.png", "?use=listing");
  await dev.call("PUT", `/api/app/properties/${id}/media`, { items: [{ kind: "image", url: up.body.data.url }] });
  const early = await dev.call("POST", `/api/app/properties/${id}/submit`);
  assert.equal(early.status, 400);
  assert.ok(early.body.missing.some((m) => m.startsWith("Project status")));
  assert.ok(early.body.missing.some((m) => m.startsWith("Unit types")));

  const fixed = await dev.call("PUT", `/api/app/properties/${id}`, {
    projectStatus: "under_construction",
    possessionDate: "2028-06",
    configurations: ["2 BHK", "3 BHK", "3 BHK"],
    reraNumber: "P52100012345",
    carpetArea: 750,
    areaMax: 1400,
    totalUnits: 420,
  });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.deepEqual(fixed.body.data.configurations, ["2 BHK", "3 BHK"]);
  assert.equal((await dev.call("POST", `/api/app/properties/${id}/submit`)).status, 200);
  assert.equal((await admin("POST", `/api/admin/properties/${id}/moderate`, { action: "approve" })).status, 200);
  const pub = await client().call("GET", `/api/public/india/properties/${fixed.body.data.slug}`);
  assert.equal(pub.body.data.purpose, "project");
  assert.equal(pub.body.data.priceMax, 12000000);
  assert.equal(pub.body.data.possessionDate, "2028-06");
  assert.equal(pub.body.data.reraNumber, "P52100012345");

  const badDate = await dev.call("POST", "/api/app/properties", { ...project, priceMax: null, possessionDate: "June 2028" });
  assert.ok(badDate.body.fields.possessionDate);
});

test("admin uses the same listing form: create, photos, publish, edit live without review", async () => {
  const create = await admin("POST", "/api/admin/listings", { ...listing, title: "Admin listed 3 BHK villa in Wakad", region: "UK" });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  const id = create.body.data.id;
  assert.equal(create.body.data.region, "India", "listings are India only");
  assert.equal(create.body.data.listedBy, "admin");

  const missing = await admin("POST", `/api/admin/listings/${id}/publish`);
  assert.equal(missing.status, 400);
  assert.ok(missing.body.missing.includes("At least one photo"));

  const fd = new FormData();
  fd.append("file", new Blob([await photo()]), "a.png");
  const up = await fetch(`${base}/api/uploads?scope=properties`, { method: "POST", headers: { Authorization: `Bearer ${adminToken}` }, body: fd }).then((r) => r.json());
  assert.match(up.data.url, /^\/uploads\/properties\//);
  const pdf = new FormData();
  pdf.append("file", new Blob([Buffer.from("%PDF-1.4 test")]), "plan.pdf");
  const plan = await fetch(`${base}/api/uploads?scope=properties`, { method: "POST", headers: { Authorization: `Bearer ${adminToken}` }, body: pdf }).then((r) => r.json());
  assert.equal(plan.data.kind, "pdf");
  const media = await admin("PUT", `/api/admin/listings/${id}/media`, { items: [{ kind: "image", url: up.data.url }, { kind: "floor_plan", url: plan.data.url }] });
  assert.equal(media.status, 200, JSON.stringify(media.body));

  const pub = await admin("POST", `/api/admin/listings/${id}/publish`);
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.data.state, "live");
  const edit = await admin("PUT", `/api/admin/listings/${id}`, { price: 9900000 });
  assert.equal(edit.body.data.state, "live", "staff edits do not send a listing back to review");
  const list = await admin("GET", "/api/admin/listings?q=Wakad");
  assert.equal(list.body.data[0].id, id);
  assert.equal((await client().call("GET", "/api/admin/listings")).status, 401);
  const owner = await signup("owner");
  assert.equal((await owner.call("GET", "/api/admin/listings")).status, 401, "member accounts never reach admin listings");
});

test("listing photos get keyword file names and alt text from the listing", async () => {
  const owner = await signup("owner");
  const created = await owner.call("POST", "/api/app/properties", { ...listing, bhk: 3, locality: "Baner", city: "Pune" });
  const id = created.body.data.id;
  const up = await owner.upload(await photo(), "IMG_2041.png", `?use=listing&property=${id}`);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.match(up.body.data.url, /^\/uploads\/properties\/pune\/3-bhk-flat-for-sale-in-baner-pune-[a-z0-9]{6}\.webp$/);
  const up2 = await owner.upload(await photo(), "b.png", `?use=listing&property=${id}`);
  assert.notEqual(up2.body.data.url, up.body.data.url, "each photo gets its own name");

  // Someone else's listing id does not name the file after that listing.
  const other = await signup("owner");
  const foreign = await other.upload(await photo(), "c.png", `?use=listing&property=${id}`);
  assert.match(foreign.body.data.url, /^\/uploads\/properties\/\d{4}\/\d{2}\//);

  await owner.call("PUT", `/api/app/properties/${id}/media`, {
    items: [
      { kind: "image", url: up.body.data.url },
      { kind: "image", url: up2.body.data.url, caption: "Living room" },
    ],
  });
  const mine = await owner.call("GET", `/api/app/properties/${id}`);
  assert.equal(mine.body.data.images[0].alt, "3 BHK Flat for Sale in Baner, Pune");
  assert.equal(mine.body.data.images[1].alt, "Living room – 3 BHK Flat for Sale in Baner, Pune");
  assert.equal(mine.body.data.coverAlt, "3 BHK Flat for Sale in Baner, Pune");

  // Admin banner uploads can be named after the banner title.
  const fd = new FormData();
  fd.append("file", new Blob([await photo()]), "hero.png");
  const banner = await fetch(`${base}/api/uploads?scope=banners&name=${encodeURIComponent("Homes in Pune – festive offers!")}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fd,
  }).then((r) => r.json());
  assert.match(banner.data.url, /^\/uploads\/banners\/home\/homes-in-pune-festive-offers-[a-z0-9]{6}\.webp$/);
});

test("call / WhatsApp hands out the lister's number only after the buyer's details, and logs a lead", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner, { contactName: "Asha Owner", contactPhone: "98765 00011", whatsappPhone: "9876500022" });
  assert.equal(p.contactPhone, "+919876500011");
  assert.equal(p.whatsappPhone, "+919876500022");
  assert.equal(
    (await owner.call("PUT", `/api/app/properties/${p.id}`, { contactPhone: "12345" })).status,
    400,
    "bad numbers are refused"
  );

  // The public listing never carries the number.
  const pub = await client().call("GET", `/api/public/india/properties/${p.slug}`);
  assert.equal(pub.status, 200);
  assert.ok(!JSON.stringify(pub.body).includes("9876500011"));
  assert.equal(pub.body.data.listerName, "Asha Owner");
  assert.equal(pub.body.data.canCall, true);

  const url = `/api/public/india/properties/${p.slug}/contact`;
  // Call still asks for the buyer's details first.
  const anonCall = await client().call("POST", url, { channel: "call" });
  assert.equal(anonCall.status, 400);
  assert.ok(anonCall.body.fields.phone && anonCall.body.fields.consent);
  // WhatsApp opens straight away: the number comes back, the click is counted, no lead without details.
  const anon = await client().call("POST", url, { channel: "whatsapp" });
  assert.equal(anon.status, 200, JSON.stringify(anon.body));
  assert.equal(anon.body.data.whatsapp, "+919876500022");

  const ok = await client().call("POST", url, { channel: "whatsapp", name: "Ravi Buyer", phone: "9811100099", consent: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.data, { name: "Asha Owner", phone: "+919876500011", whatsapp: "+919876500022" });

  const leads = await owner.call("GET", "/api/app/leads");
  assert.equal(leads.body.total, 1);
  assert.equal(leads.body.data[0].source, "whatsapp_click");

  // Link-preview picture: a 1200x630 JPEG of the cover.
  const res = await fetch(`${base}/api/public/india/properties/${p.slug}/share.jpg`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [1200, 630, "jpeg"]);
});

test("without a listing number, the lister's account phone is used", async () => {
  const owner = await signup("owner");
  const p = await liveListing(owner);
  const r = await client().call("POST", `/api/public/india/properties/${p.slug}/contact`, { channel: "call", name: "Ravi", phone: "9811100098", consent: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.data.phone);
  assert.equal(r.body.data.whatsapp, r.body.data.phone);
});

test("accounts without a mobile number (Google sign-ups) can add one; it must be valid and unused", async () => {
  const a = await signup("buyer");
  const b = await signup("buyer");
  // As if the account came from Google sign-in, which has no number.
  db.prepare("UPDATE users SET phone = NULL, phone_verified = 0 WHERE id = ?").run(a.account.id);
  assert.equal((await a.call("GET", "/api/account/me")).body.data.phone, "");

  assert.equal((await client().call("POST", "/api/account/me/phone", { phone: "9811100055" })).status, 401);
  const bad = await a.call("POST", "/api/account/me/phone", { phone: "12345" });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.phone);
  const taken = await a.call("POST", "/api/account/me/phone", { phone: b.phone });
  assert.equal(taken.status, 409);

  const ok = await a.call("POST", "/api/account/me/phone", { phone: "98111 00055" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.phone, "+919811100055");
  assert.equal(ok.body.data.phoneVerified, false);
  assert.equal((await a.call("GET", "/api/account/me")).body.data.phone, "+919811100055");
});

test("signup needs no email code; the email starts unverified", async () => {
  const c = client();
  const phone = String(++seq);
  const sent = await c.call("POST", "/api/account/otp/send", { phone, purpose: "signup" });
  const ok = await c.call("POST", "/api/account/otp/verify-signup", { phone, code: sent.body.devCode });
  resetRateLimits();
  const r = await c.call("POST", "/api/account/register", {
    name: "No Code",
    email: `nocode${phone}@test.dev`,
    phone,
    password: "Secret123",
    confirmPassword: "Secret123",
    accountType: "buyer",
    acceptTerms: true,
    phoneTicket: ok.body.data.phoneTicket,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.emailVerified, false);
});

test("quick rent post: no title or description needed; rent details saved and shown", async () => {
  const owner = await signup("owner");
  const bad = await owner.call("POST", "/api/app/properties", {
    purpose: "rent", category: "residential", type: "Apartment", city: "Pune", locality: "Baner", availableFrom: "2027-02-31x",
  });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.availableFrom);

  const p = await liveListing(owner, {
    title: "", description: "", purpose: "rent", price: 25000, deposit: 50000, bhk: 2, carpetArea: 900,
    furnishing: "semi", availableFrom: "2027-01-15", preferredTenants: "family",
  });
  assert.equal(p.title, "2 BHK flat for rent in Baner, Pune");
  assert.match(p.slug, /^2-bhk-flat-for-rent-in-baner-pune-[a-z0-9_-]{6}$/i, p.slug);
  assert.match(p.description, /Monthly rent ₹25,000 with a security deposit of ₹50,000/);
  assert.match(p.description, /Available from 15 January 2027/);
  assert.equal(p.availableFrom, "2027-01-15");
  assert.equal(p.preferredTenants, "family");

  // Step-by-step form: the first save knows only type and place; the draft's
  // address follows the BHK added next, but a listing that went live keeps its URL.
  const draft = await owner.call("POST", "/api/app/properties", { purpose: "rent", category: "residential", type: "Apartment", city: "Pune", locality: "Wakad", possession: "ready" });
  assert.equal(draft.body.data.possession, "", "rentals have no possession");
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  assert.match(draft.body.data.slug, /^flat-for-rent-in-wakad-pune-/);
  const step2 = await owner.call("PUT", `/api/app/properties/${draft.body.data.id}`, { ...draft.body.data, bhk: 3, price: 30000 });
  assert.equal(step2.status, 200, JSON.stringify(step2.body));
  assert.equal(step2.body.data.title, "3 BHK flat for rent in Wakad, Pune");
  assert.match(step2.body.data.slug, /^3-bhk-flat-for-rent-in-wakad-pune-/);

  const pub = await client().call("GET", `/api/public/india/properties/${p.slug}`);
  assert.equal(pub.body.data.preferredTenants, "family");

  // Switched to "Sell": rent-only details are cleared.
  const sale = await owner.call("PUT", `/api/app/properties/${p.id}`, { purpose: "sale", price: 9000000 });
  assert.equal(sale.status, 200, JSON.stringify(sale.body));
  assert.equal(sale.body.data.availableFrom, "");
  assert.equal(sale.body.data.deposit, null);
  assert.equal(sale.body.data.slug, p.slug, "a listing that went live keeps its address");
});

test("blog posts: daily view count, like toggle, comments need an account", async () => {
  const anon = client();
  const url = "/api/public/India/blog/buying/first-time-home-buyer-checklist";
  assert.equal((await anon.call("POST", `${url}/view`)).body.data.views, 1);
  assert.equal((await anon.call("POST", `${url}/view`)).body.data.views, 1, "same visitor, same day: counted once");
  assert.equal((await anon.call("POST", `${url}/like`)).body.data.likes, 1);
  const off = await anon.call("POST", `${url}/like`);
  assert.deepEqual(off.body.data, { liked: false, likes: 0 });
  assert.equal((await anon.call("POST", `${url}/comments`, { body: "Nice" })).status, 401);
  assert.equal((await anon.call("GET", "/api/public/India/blog/Bad_Slug/x")).status, 400);

  const reader = await signup("buyer", { name: "Asha Reader" });
  const made = await reader.call("POST", `${url}/comments`, { body: "Very useful checklist." });
  assert.equal(made.status, 201);
  assert.equal(made.body.data.name, "Asha Reader");
  const seen = await anon.call("GET", url);
  assert.equal(seen.body.data.comments.length, 1);
  assert.equal(seen.body.data.comments[0].mine, false);
  assert.equal((await anon.call("DELETE", `${url}/comments/${made.body.data.id}`)).status, 401);
  assert.equal((await reader.call("DELETE", `${url}/comments/${made.body.data.id}`)).status, 204);
  assert.equal((await anon.call("GET", url)).body.data.comments.length, 0);
});

test("blog posts: starting articles published; admin creates, edits, drafts and deletes", async () => {
  const pub = client();
  const list = await pub.call("GET", "/api/public/India/posts");
  assert.equal(list.status, 200);
  assert.ok(list.body.data.length >= 8, "starting articles are there");
  assert.equal(list.body.data[0].content, undefined, "list has no full text");
  const one = await pub.call("GET", "/api/public/India/posts/buying/first-time-home-buyer-checklist");
  assert.ok(one.body.data.words > 1200);
  assert.equal(one.body.data.faqs.length, 7);

  assert.equal((await pub.call("POST", "/api/blog", { title: "x" })).status, 401, "admin only");
  const bad = await admin("POST", "/api/blog", { title: "Hi", category: "nope", status: "published" });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.category && bad.body.fields.title && bad.body.fields.excerpt);

  const made = await admin("POST", "/api/blog", {
    region: "India", category: "buying", title: "Test Guide To Plots", status: "draft",
    content: '<p>Hello <script>alert(1)</script><a href="javascript:x" onclick="y">link</a></p>',
    faqs: [{ q: "Q1?", a: "A1" }, { q: "", a: "dropped" }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const p = made.body.data;
  assert.equal(p.slug, "test-guide-to-plots");
  assert.ok(!/script|onclick|javascript:/.test(p.content), p.content);
  assert.equal(p.faqs.length, 1);
  assert.equal((await pub.call("GET", "/api/public/India/posts/buying/test-guide-to-plots")).status, 404, "drafts are hidden");

  const dup = await admin("POST", "/api/blog", { category: "buying", title: "Test Guide To Plots" });
  assert.equal(dup.status, 409);

  const up = await admin("PUT", `/api/blog/${p.id}`, { status: "published", excerpt: "Short summary.", content: `<p>${"word ".repeat(30)}</p>` });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal((await pub.call("GET", "/api/public/India/posts/buying/test-guide-to-plots")).status, 200);
  assert.equal((await admin("DELETE", `/api/blog/${p.id}`)).status, 204);

  // Each site has its own topics.
  const uk = await admin("POST", "/api/blog", { region: "UK", category: "home-buying", title: "Test guide for the UK", status: "draft" });
  assert.equal(uk.status, 201);
  assert.ok((await admin("GET", `/api/blog/${uk.body.data.id}`)).body.categories.some((c) => c.slug === "mortgages"));
  assert.ok((await admin("POST", "/api/blog", { region: "UK", category: "rera", title: "Wrong topic for UK" })).body.fields.category);
  assert.equal((await pub.call("GET", "/api/public/UK/posts")).body.data.length, 0, "drafts are not public");
  assert.equal((await admin("DELETE", `/api/blog/${uk.body.data.id}`)).status, 204);
  assert.equal((await pub.call("GET", "/api/public/India/posts/buying/test-guide-to-plots")).status, 404);
});

test("news: separate from the blog, seeded per region, sourced, one lead story", async () => {
  const pub = client();
  for (const region of ["India", "UK", "US"]) {
    const list = await pub.call("GET", `/api/public/${region}/news`);
    assert.equal(list.status, 200);
    assert.ok(list.body.data.length >= 4, `${region} has starting stories`);
    assert.ok(list.body.data.every((n) => n.sourceName && /^https:\/\//.test(n.sourceUrl)), "every story names its source");
    assert.equal(list.body.data.filter((n) => n.featured).length, 1, "one lead story");
    assert.ok(list.body.categories.some((c) => c.slug === "rates"));
  }
  const india = (await pub.call("GET", "/api/public/India/news")).body.data;
  assert.ok(!india.some((n) => n.slug === "first-time-home-buyer-checklist"), "blog posts are not news");
  const one = await pub.call("GET", "/api/public/India/news/rbi-hikes-repo-rate-to-6-percent-december-2026");
  assert.equal(one.status, 200);
  assert.ok(one.body.data.keyPoints.length >= 3 && one.body.data.content.includes("<h2>"));

  assert.equal((await pub.call("POST", "/api/news", { title: "x" })).status, 401, "admin only");
  const bad = await admin("POST", "/api/news", { title: "Hi", category: "nope", status: "published", sourceUrl: "ftp://x" });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.category && bad.body.fields.title && bad.body.fields.sourceUrl && bad.body.fields.sourceName);

  const made = await admin("POST", "/api/news", {
    region: "UK", category: "market", title: "Test Story About Prices", featured: true, status: "published",
    excerpt: "One line.", content: `<p>${"word ".repeat(30)}<script>x</script></p>`, keyPoints: ["A", "", "B"],
    sourceName: "Test source", sourceUrl: "https://example.com/report",
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(made.body.data.keyPoints, ["A", "B"]);
  assert.ok(!/script/.test(made.body.data.content));
  const uk = (await pub.call("GET", "/api/public/UK/news")).body.data;
  assert.equal(uk.filter((n) => n.featured).length, 1);
  assert.equal(uk.find((n) => n.featured).slug, "test-story-about-prices", "new lead replaces the old one");
  // Copying a story to another site was removed.
  assert.equal((await admin("POST", `/api/news/${made.body.data.id}/copy`, { region: "US" })).status, 404);
  assert.equal((await admin("PUT", `/api/news/${made.body.data.id}`, { status: "draft" })).status, 200);
  assert.equal((await pub.call("GET", "/api/public/UK/news/test-story-about-prices")).status, 404, "drafts are hidden");
  assert.equal((await admin("DELETE", `/api/news/${made.body.data.id}`)).status, 204);
});
