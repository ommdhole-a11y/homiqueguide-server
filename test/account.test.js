// End-to-end tests for Phase 0 (admin protection) and Phase 1 (accounts).
// Each run uses a fresh temporary database. Run with: npm test

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-test-"));
process.env.DATA_DIR = dataDir;
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-checks-123456";
process.env.SMS_PROVIDER = "console";
process.env.NODE_ENV = "test";
process.env.DASHBOARD_URL = "http://dash.test";

const { default: db } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { resetRateLimits } = await import("../src/lib/security.js");
const bcrypt = (await import("bcryptjs")).default;

let server;
let base;
const realLog = console.log;

before(async () => {
  console.log = () => {}; // keep dev SMS/email logs out of test output
  db.prepare(
    "INSERT INTO users (id, name, email, password_hash, role) VALUES ('admin1', 'Admin', 'admin@test.dev', ?, 'admin')"
  ).run(bcrypt.hashSync("AdminPass1", 4));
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

// Small client that keeps the session cookie like a browser would.
function client() {
  let cookie = "";
  return {
    get cookie() {
      return cookie;
    },
    async call(method, url, body, headers = {}) {
      const res = await fetch(base + url, {
        method,
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          "X-HQ-Client": "1",
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.getSetCookie?.() || [];
      for (const c of set) {
        const [pair] = c.split(";");
        if (pair.startsWith("hq_session=")) cookie = /Expires=Thu, 01 Jan 1970/.test(c) || pair === "hq_session=" ? "" : pair;
      }
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* empty body */
      }
      return { status: res.status, body: json, headers: res.headers };
    },
  };
}

let phoneSeq = 9000000000;
const nextPhone = () => String(++phoneSeq);

// Email codes come back as devCode in tests (no SMTP configured).
async function confirmEmail(c, email) {
  const sent = await c.call("POST", "/api/account/otp/email/send", { email, purpose: "signup" });
  if (sent.status !== 200) return undefined; // e.g. email already registered: let register report it
  const v = await c.call("POST", "/api/account/otp/email/verify-signup", { email, code: sent.body.devCode });
  return v.body.data?.emailTicket;
}

async function register(c, overrides = {}) {
  const phone = overrides.phone || nextPhone();
  const sent = await c.call("POST", "/api/account/otp/send", { phone, purpose: "signup" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const verified = await c.call("POST", "/api/account/otp/verify-signup", { phone, code: sent.body.devCode });
  assert.equal(verified.status, 200);
  const email = overrides.email || `user${phone}@test.dev`;
  const emailTicket = await confirmEmail(c, email);
  return c.call("POST", "/api/account/register", {
    name: "Asha Verma",
    email,
    emailTicket,
    phone,
    password: "Secret123",
    confirmPassword: "Secret123",
    accountType: "buyer",
    acceptTerms: true,
    phoneTicket: verified.body.data.phoneTicket,
    ...overrides,
  });
}

// ---------------------------------------------------------------- Phase 0

test("admin API rejects requests without a token", async () => {
  const r = await client().call("GET", "/api/leads");
  assert.equal(r.status, 401);
});

test("admin login works for staff and the token opens admin routes", async () => {
  const c = client();
  const r = await c.call("POST", "/api/auth/login", { email: "admin@test.dev", password: "AdminPass1" });
  assert.equal(r.status, 200);
  const leads = await c.call("GET", "/api/leads", undefined, { Authorization: `Bearer ${r.body.token}` });
  assert.equal(leads.status, 200);
});

test("admin leads are grouped by where they came from and can be assigned", async () => {
  const c = client();
  const token = (await c.call("POST", "/api/auth/login", { email: "admin@test.dev", password: "AdminPass1" })).body.token;
  const auth = { Authorization: `Bearer ${token}` };
  for (const source of ["contact", "dealers"]) {
    const r = await client().call("POST", "/api/public/india/leads", { name: `From ${source}`, email: "g@test.dev", phone: "+919811100022", message: "Hello there", source });
    assert.equal(r.status, 201);
  }
  const rows = (await c.call("GET", "/api/leads", undefined, auth)).body.data;
  const contact = rows.find((l) => l.name === "From contact");
  assert.equal(contact.group, "contact");
  assert.equal(rows.find((l) => l.name === "From dealers").group, "dealers");
  assert.equal((await client().call("GET", "/api/leads/assignees")).status, 401);
  assert.equal((await client().call("POST", "/api/leads/assign", { ids: [contact.id] })).status, 401);
  const people = (await c.call("GET", "/api/leads/assignees", undefined, auth)).body.data;
  const given = await c.call("POST", "/api/leads/assign", { ids: [contact.id], userId: people[0].id }, auth);
  assert.equal(given.body.data[0].assignedTo, people[0].id);
  assert.equal((await c.call("POST", "/api/leads/assign", { ids: [contact.id], userId: "nobody" }, auth)).status, 400);
  assert.equal((await c.call("POST", "/api/leads/assign", { ids: [contact.id], userId: "" }, auth)).body.data[0].assignedTo, "");
});

test("a public account can neither log in to admin nor use a forged admin token", async () => {
  const c = client();
  const reg = await register(c);
  assert.equal(reg.status, 201);
  const adminLogin = await c.call("POST", "/api/auth/login", { email: reg.body.data.email, password: "Secret123" });
  assert.equal(adminLogin.status, 401);

  const jwt = (await import("jsonwebtoken")).default;
  const forged = jwt.sign({ sub: reg.body.data.id, role: "admin" }, process.env.JWT_SECRET);
  const r = await c.call("GET", "/api/leads", undefined, { Authorization: `Bearer ${forged}` });
  assert.equal(r.status, 401, "member user id must not pass the admin check");
});

test("security headers are set and errors do not leak internals", async () => {
  const r = await fetch(`${base}/api/health`);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("x-powered-by"), null);
  const bad = await fetch(`${base}/api/account/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-HQ-Client": "1" },
    body: "{not json",
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "Invalid JSON body.");
});

test("writes without the client header are blocked (CSRF guard)", async () => {
  const r = await client().call("POST", "/api/account/login", { email: "a@b.co", password: "x" }, { "X-HQ-Client": "" });
  assert.equal(r.status, 403);
});

// ---------------------------------------------------------------- registration

test("registration validates fields and requires a verified phone", async () => {
  const c = client();
  const r = await c.call("POST", "/api/account/register", {
    name: "A",
    email: "bad",
    phone: "123",
    password: "short",
    confirmPassword: "different",
    accountType: "wizard",
  });
  assert.equal(r.status, 400);
  for (const f of ["name", "email", "phone", "password", "confirmPassword", "accountType", "acceptTerms"]) {
    assert.ok(r.body.fields[f], `expected error for ${f}`);
  }
  const phone = nextPhone();
  const noOtp = await c.call("POST", "/api/account/register", {
    name: "Ravi Kumar",
    email: `ravi${phone}@test.dev`,
    phone,
    password: "Secret123",
    confirmPassword: "Secret123",
    accountType: "owner",
    acceptTerms: true,
  });
  assert.equal(noOtp.status, 400);
  assert.match(noOtp.body.fields.phone, /Verify/);
});

test("registration creates a session, hashes the password and blocks duplicates", async () => {
  const c = client();
  const phone = nextPhone();
  const r = await register(c, { phone, accountType: "agent" });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.roles, ["agent"]);
  assert.equal(r.body.data.phoneVerified, true);
  assert.ok(c.cookie.startsWith("hq_session="));

  const row = db.prepare("SELECT password_hash, phone FROM users WHERE id = ?").get(r.body.data.id);
  assert.ok(row.password_hash.startsWith("$argon2id$"), "Argon2id hash stored");
  assert.equal(row.phone, `+91${phone}`);

  const me = await c.call("GET", "/api/account/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.data.email, r.body.data.email);

  const again = await client().call("POST", "/api/account/otp/send", { phone, purpose: "signup" });
  assert.equal(again.status, 409, "same phone cannot start a second signup");

  const dupEmail = await register(client(), { email: r.body.data.email });
  assert.equal(dupEmail.status, 409);
});

test("agency registration requires and stores company details", async () => {
  const missing = await register(client(), { accountType: "agency" });
  assert.equal(missing.status, 400);
  assert.ok(missing.body.fields.companyName);

  const ok = await register(client(), {
    accountType: "developer",
    company: { name: "Skyline Builders", reraNumber: "P52100012345", website: "https://skyline.example", gstNumber: "27abcde1234f1z5" },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.isCompany, true);
  assert.equal(ok.body.data.profile.companyName, "Skyline Builders");
  assert.equal(ok.body.data.profile.gstNumber, "27ABCDE1234F1Z5");
});

// ---------------------------------------------------------------- login

test("email login, wrong password message, and lockout after 5 failures", async () => {
  const reg = await register(client());
  const email = reg.body.data.email;

  const wrong = await client().call("POST", "/api/account/login", { email, password: "Wrong1234" });
  assert.equal(wrong.status, 401);
  const unknown = await client().call("POST", "/api/account/login", { email: "nobody@test.dev", password: "Wrong1234" });
  assert.equal(unknown.body.error, wrong.body.error, "same message for unknown email");

  const c = client();
  const ok = await c.call("POST", "/api/account/login", { email, password: "Secret123", remember: true });
  assert.equal(ok.status, 200);
  assert.ok(c.cookie);

  for (let i = 0; i < 5; i++) await client().call("POST", "/api/account/login", { email, password: "Wrong1234" });
  const locked = await client().call("POST", "/api/account/login", { email, password: "Secret123" });
  assert.equal(locked.status, 423, "locked after 5 failures, even with the right password");
});

test("OTP login: unknown numbers get the same answer, codes expire after 5 wrong tries", async () => {
  const phone = nextPhone();
  await register(client(), { phone });

  const unknown = await client().call("POST", "/api/account/otp/send", { phone: nextPhone(), purpose: "login" });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.devCode, undefined, "no code is created for unknown numbers");

  const sent = await client().call("POST", "/api/account/otp/send", { phone, purpose: "login" });
  assert.ok(sent.body.devCode);
  const tooSoon = await client().call("POST", "/api/account/otp/send", { phone, purpose: "login" });
  assert.equal(tooSoon.status, 429, "30-second resend cooldown");

  const c = client();
  const bad = await c.call("POST", "/api/account/login/otp", { phone, code: "000000" === sent.body.devCode ? "111111" : "000000" });
  assert.equal(bad.status, 401);
  const good = await c.call("POST", "/api/account/login/otp", { phone, code: sent.body.devCode });
  assert.equal(good.status, 200);
  const reused = await client().call("POST", "/api/account/login/otp", { phone, code: sent.body.devCode });
  assert.equal(reused.status, 401, "a code works only once");

  db.prepare("UPDATE otp_codes SET created_at = datetime('now', '-1 minute') WHERE target = ?").run(`+91${phone}`);
  const sent2 = await client().call("POST", "/api/account/otp/send", { phone, purpose: "login" });
  const wrong = sent2.body.devCode === "123456" ? "654321" : "123456";
  for (let i = 0; i < 5; i++) await client().call("POST", "/api/account/login/otp", { phone, code: wrong });
  const dead = await client().call("POST", "/api/account/login/otp", { phone, code: sent2.body.devCode });
  assert.equal(dead.status, 401, "code is dead after 5 wrong attempts");
});

// ---------------------------------------------------------------- sessions

test("logout, sessions list, revoking another user's session, and logout everywhere", async () => {
  const reg = await register(client());
  const email = reg.body.data.email;
  const a = client();
  const b = client();
  await a.call("POST", "/api/account/login", { email, password: "Secret123" });
  await b.call("POST", "/api/account/login", { email, password: "Secret123" });

  const list = await a.call("GET", "/api/account/sessions");
  assert.ok(list.body.data.length >= 2);
  assert.equal(list.body.data.filter((s) => s.current).length, 1);

  // Another account cannot revoke these sessions (IDOR check).
  const other = client();
  await register(other);
  const steal = await other.call("DELETE", `/api/account/sessions/${list.body.data[0].id}`);
  assert.equal(steal.status, 404);

  const all = await a.call("POST", "/api/account/logout-all");
  assert.equal(all.status, 200);
  assert.equal((await b.call("GET", "/api/account/me")).status, 401, "other device signed out");

  const c = client();
  await c.call("POST", "/api/account/login", { email, password: "Secret123" });
  await c.call("POST", "/api/account/logout");
  assert.equal(c.cookie, "");
});

test("expired sessions are rejected", async () => {
  const c = client();
  const reg = await register(c);
  db.prepare("UPDATE user_sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = ?").run(reg.body.data.id);
  assert.equal((await c.call("GET", "/api/account/me")).status, 401);
});

// ---------------------------------------------------------------- password reset

test("forgot password never reveals whether an account exists", async () => {
  const reg = await register(client());
  const known = await client().call("POST", "/api/account/password/forgot", { identifier: reg.body.data.email });
  const unknown = await client().call("POST", "/api/account/password/forgot", { identifier: "ghost@test.dev" });
  assert.equal(known.status, 200);
  assert.equal(known.body.message, unknown.body.message);
});

test("reset by email link: works once, signs out all devices, new password works", async () => {
  const c = client();
  const reg = await register(c);
  const email = reg.body.data.email;

  // Capture the emailed link from the dev mail log.
  let link = "";
  console.log = (msg) => {
    const m = String(msg).match(/reset-password\?token=([\w-]+)/);
    if (m) link = m[1];
  };
  await client().call("POST", "/api/account/password/forgot", { identifier: email });
  console.log = () => {};
  assert.ok(link, "reset email was produced");

  const r = await client().call("POST", "/api/account/password/reset", { token: link, password: "NewPass456", confirmPassword: "NewPass456" });
  assert.equal(r.status, 200);
  const again = await client().call("POST", "/api/account/password/reset", { token: link, password: "Other7890", confirmPassword: "Other7890" });
  assert.equal(again.status, 400, "link works only once");

  assert.equal((await c.call("GET", "/api/account/me")).status, 401, "old session revoked");
  assert.equal((await client().call("POST", "/api/account/login", { email, password: "Secret123" })).status, 401);
  assert.equal((await client().call("POST", "/api/account/login", { email, password: "NewPass456" })).status, 200);
});

test("reset by SMS OTP", async () => {
  const phone = nextPhone();
  const reg = await register(client(), { phone });
  const f = await client().call("POST", "/api/account/password/forgot", { identifier: phone });
  assert.ok(f.body.devCode);
  const r = await client().call("POST", "/api/account/password/reset", {
    phone,
    code: f.body.devCode,
    password: "ByPhone789",
    confirmPassword: "ByPhone789",
  });
  assert.equal(r.status, 200);
  const login = await client().call("POST", "/api/account/login", { email: reg.body.data.email, password: "ByPhone789" });
  assert.equal(login.status, 200);
});

// ---------------------------------------------------------------- profile

test("profile update and password change (other devices signed out)", async () => {
  const a = client();
  const reg = await register(a);
  const b = client();
  await b.call("POST", "/api/account/login", { email: reg.body.data.email, password: "Secret123" });

  const up = await a.call("PATCH", "/api/account/me", { name: "Asha V.", profile: { city: "Pune", companyWebsite: "nope" } });
  assert.equal(up.status, 400);
  const ok = await a.call("PATCH", "/api/account/me", { name: "Asha V.", profile: { city: "Pune" } });
  assert.equal(ok.body.data.name, "Asha V.");
  assert.equal(ok.body.data.profile.city, "Pune");

  const wrong = await a.call("POST", "/api/account/password/change", { currentPassword: "nope", newPassword: "Fresh1234" });
  assert.equal(wrong.status, 400);
  const changed = await a.call("POST", "/api/account/password/change", { currentPassword: "Secret123", newPassword: "Fresh1234" });
  assert.equal(changed.status, 200);
  assert.equal((await a.call("GET", "/api/account/me")).status, 200, "current device stays signed in");
  assert.equal((await b.call("GET", "/api/account/me")).status, 401, "other device signed out");
});

// ---------------------------------------------------------------- Google / config

test("Google login reports unavailable when not configured, and config is honest", async () => {
  const cfg = await client().call("GET", "/api/account/config");
  assert.equal(cfg.body.data.google, false);
  assert.equal(cfg.body.data.smsOtp, true);
  assert.equal(cfg.body.data.smsDevMode, true);
  const r = await client().call("GET", "/api/account/google/start");
  assert.equal(r.status, 302);
  assert.match(r.headers.get("location"), /error=google_unavailable/);
});

test("Google callback rejects a missing or forged state", async () => {
  process.env.GOOGLE_CLIENT_ID = "cid";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_REDIRECT_URI = "http://api.test/cb";
  try {
    const start = await client().call("GET", "/api/account/google/start");
    assert.match(start.headers.get("location"), /^https:\/\/accounts\.google\.com\//);
    const cb = await client().call("GET", "/api/account/google/callback?state=forged&code=x");
    assert.match(cb.headers.get("location"), /error=state/);
  } finally {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_REDIRECT_URI;
  }
});

test("audit log records account events", async () => {
  const reg = await register(client());
  const rows = db.prepare("SELECT action FROM audit_logs WHERE actor_id = ?").all(reg.body.data.id).map((r) => r.action);
  assert.ok(rows.includes("account.registered"));
});

test("rate limit kicks in on repeated login attempts from one IP", async () => {
  let last;
  for (let i = 0; i < 21; i++) {
    last = await client().call("POST", "/api/account/login", { email: "x@test.dev", password: "Wrong1234" });
  }
  assert.equal(last.status, 429);
});

test("signup does not ask for an email code; a valid code still marks the email verified", async () => {
  const c = client();
  const phone = nextPhone();
  const email = `confirm${phone}@test.dev`;
  const sent = await c.call("POST", "/api/account/otp/send", { phone, purpose: "signup" });
  const pv = await c.call("POST", "/api/account/otp/verify-signup", { phone, code: sent.body.devCode });
  const base = {
    name: "Neha Shah", email, phone, password: "Secret123", confirmPassword: "Secret123",
    accountType: "owner", acceptTerms: true, phoneTicket: pv.body.data.phoneTicket,
  };

  // A valid email code (an older client may still send one) marks the email verified.
  const mail = await c.call("POST", "/api/account/otp/email/send", { email, purpose: "signup" });
  assert.equal(mail.status, 200);
  const ok = await c.call("POST", "/api/account/otp/email/verify-signup", { email, code: mail.body.devCode });
  assert.equal(ok.status, 200);
  const reg = await c.call("POST", "/api/account/register", { ...base, emailTicket: ok.body.data.emailTicket });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.equal(reg.body.data.emailVerified, true);

  const again = await client().call("POST", "/api/account/otp/email/send", { email, purpose: "signup" });
  assert.equal(again.status, 409, "taken emails cannot start a new signup");

  // Without any code, and with a code for another email, signup still works, unverified.
  const c2 = client();
  const phone2 = nextPhone();
  const s2 = await c2.call("POST", "/api/account/otp/send", { phone: phone2, purpose: "signup" });
  const p2 = await c2.call("POST", "/api/account/otp/verify-signup", { phone: phone2, code: s2.body.devCode });
  const forged = await c2.call("POST", "/api/account/register", {
    ...base, email: `x${email}`, phone: phone2, phoneTicket: p2.body.data.phoneTicket, emailTicket: ok.body.data.emailTicket,
  });
  assert.equal(forged.status, 201, JSON.stringify(forged.body));
  assert.equal(forged.body.data.emailVerified, false);
});

test("email code login works once and hides unknown emails", async () => {
  const reg = await register(client());
  const email = reg.body.data.email;
  const unknown = await client().call("POST", "/api/account/otp/email/send", { email: "nobody-here@test.dev", purpose: "login" });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.devCode, undefined, "no code is created for unknown emails");

  const c = client();
  const sent = await c.call("POST", "/api/account/otp/email/send", { email, purpose: "login" });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message, unknown.body.message.replace("nobody-here@test.dev", "x").replace(/^If .* has/, sent.body.message.match(/^If .* has/)[0]), "same wording either way");
  const bad = await c.call("POST", "/api/account/login/email-otp", { email, code: sent.body.devCode === "000000" ? "111111" : "000000" });
  assert.equal(bad.status, 401);
  const good = await c.call("POST", "/api/account/login/email-otp", { email, code: sent.body.devCode });
  assert.equal(good.status, 200);
  assert.equal(good.body.data.email, email);
  const me = await c.call("GET", "/api/account/me");
  assert.equal(me.status, 200);
  const reused = await client().call("POST", "/api/account/login/email-otp", { email, code: sent.body.devCode });
  assert.equal(reused.status, 401, "a code works only once");

  const quick = await client().call("POST", "/api/account/otp/email/send", { email, purpose: "login" });
  assert.equal(quick.status, 429, "resend is throttled");
});

// ---------------------------------------------------------------- someone else's email

// Signs in through the real Google callback, with Google's token endpoint faked.
async function googleLogin(email, sub = `g-${email}`) {
  Object.assign(process.env, { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_REDIRECT_URI: "http://api.test/cb" });
  const realFetch = globalThis.fetch;
  const c = client();
  try {
    const start = await c.call("GET", "/api/account/google/start");
    const q = new URL(start.headers.get("location")).searchParams;
    const cookie = start.headers.getSetCookie().find((x) => x.startsWith("hq_oauth=")).split(";")[0];
    const claims = { iss: "https://accounts.google.com", aud: "cid", exp: Date.now() / 1000 + 600, nonce: q.get("nonce"), email, email_verified: true, sub, name: "Real Owner" };
    globalThis.fetch = (url, o) => String(url).startsWith("https://oauth2.googleapis.com/")
      ? Promise.resolve(new Response(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x` })))
      : realFetch(url, o);
    const r = await c.call("GET", `/api/account/google/callback?state=${q.get("state")}&code=abc`, undefined, { Cookie: cookie });
    assert.match(r.headers.get("location"), /status=ok/);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"]) delete process.env[k];
  }
  return c;
}
const loginWith = (email, password = "Secret123") => client().call("POST", "/api/account/login", { email, password });
async function phoneLogin(phone) {
  const c = client();
  const sent = await c.call("POST", "/api/account/otp/send", { phone, purpose: "login" });
  return (await c.call("POST", "/api/account/login/otp", { phone, code: sent.body.devCode || "000000" })).status;
}

test("an account opened with someone else's email is closed to its opener once the owner signs in", async () => {
  for (const way of ["google", "code", "link"]) {
    resetRateLimits();
    const opener = client();
    const email = `victim-${way}@test.dev`;
    const reg = await register(opener, { email, emailTicket: undefined });
    assert.equal(reg.body.data.emailVerified, false);
    const phone = reg.body.data.phone;

    let owner = client();
    if (way === "google") owner = await googleLogin(email);
    if (way === "code") {
      const sent = await owner.call("POST", "/api/account/otp/email/send", { email, purpose: "login" });
      assert.equal((await owner.call("POST", "/api/account/login/email-otp", { email, code: sent.body.devCode })).status, 200);
    }
    if (way === "link") {
      const { hashSecret } = await import("../src/lib/security.js");
      db.prepare("INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES ('pr-link', ?, ?, ?)").run(reg.body.data.id, hashSecret("tok"), new Date(Date.now() + 60_000).toISOString());
      assert.equal((await owner.call("POST", "/api/account/password/reset", { token: "tok", password: "Owner12345", confirmPassword: "Owner12345" })).status, 200);
      assert.equal((await owner.call("POST", "/api/account/login", { email, password: "Owner12345" })).status, 200);
    }
    const me = (await owner.call("GET", "/api/account/me")).body.data;
    assert.deepEqual([me.id, me.emailVerified, me.phoneVerified], [reg.body.data.id, true, false], way);
    assert.equal((await opener.call("GET", "/api/account/me")).status, 401, `${way}: the opener's session ends`);
    assert.equal((await loginWith(email)).status, 401, `${way}: the opener's password is gone`);
    assert.equal(await phoneLogin(phone), 401, `${way}: the opener's phone cannot sign in`);
  }
});

test("a confirmed account keeps its password and sessions when Google is added", async () => {
  const c = client();
  const email = (await register(c)).body.data.email;
  await googleLogin(email);
  assert.equal((await c.call("GET", "/api/account/me")).status, 200);
  assert.equal((await loginWith(email)).status, 200);
});
