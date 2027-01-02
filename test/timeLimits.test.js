// Outside services that take the call and never answer must not hold a request.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-limits-"));
Object.assign(process.env, { DATA_DIR: dataDir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test", CLOUDINARY_URL: "cloudinary://key:secret@demo", MAIL_FROM: "a@homiqueguide.com", SMTP_USER: "" });

const realFetch = globalThis.fetch, realTimeout = AbortSignal.timeout;
const silent = net.createServer(() => {}), open = new Set();
let asked = [], limits = [];

before(async () => {
  silent.on("connection", (s) => { open.add(s); s.on("error", () => {}); });
  await new Promise((ok) => silent.listen(0, "127.0.0.1", ok));
  // Every outside address leads to the silent server. Limits run 100 times faster.
  globalThis.fetch = (url, o) => {
    asked.push(`${o?.method || "GET"} ${new URL(url).hostname}`);
    return realFetch(`http://127.0.0.1:${silent.address().port}/`, o);
  };
  AbortSignal.timeout = (ms) => { limits.push(ms); return realTimeout(ms / 100); };
});
after(() => {
  globalThis.fetch = realFetch; AbortSignal.timeout = realTimeout;
  for (const s of open) s.destroy();
  silent.close();
});

async function stops(run, ms) {
  asked = []; limits = [];
  let guard;
  const late = new Promise((_, no) => { guard = setTimeout(() => no(new Error("still waiting after 3 s")), 3000); });
  try { return await Promise.race([run(), late]); } finally { clearTimeout(guard); assert.deepEqual([...new Set(limits)], [ms]); }
}

test("SMS codes: both providers", async () => {
  const { sendOtpSms } = await import("../src/services/sms.js");
  Object.assign(process.env, { SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "k", MSG91_OTP_TEMPLATE_ID: "t" });
  await assert.rejects(stops(() => sendOtpSms("+919800000000", "123456"), 10_000), { name: "TimeoutError" });
  assert.deepEqual(asked, ["POST control.msg91.com"]);
  Object.assign(process.env, { SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "s", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "+1" });
  await assert.rejects(stops(() => sendOtpSms("+919800000000", "123456"), 10_000), { name: "TimeoutError" });
  assert.deepEqual(asked, ["POST api.twilio.com"]);
});

test("image store: a save that ran out of time is cleaned up, and deletes stop too", async () => {
  const { default: sharp } = await import("sharp");
  const { saveAsWebp } = await import("../src/routes/uploads.js");
  const { removeFiles } = await import("../src/lib/storage.js");
  const photo = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#fff" } }).png().toBuffer();
  await assert.rejects(stops(() => saveAsWebp(photo), 20_000), { name: "TimeoutError" });
  assert.deepEqual(asked, ["POST api.cloudinary.com", "DELETE api.cloudinary.com"]);
  await assert.rejects(stops(() => removeFiles(["blog/2026/01/abc.webp"]), 20_000), { name: "TimeoutError" });
});

test("image store, R2: save and delete", async () => {
  const keep = process.env.CLOUDINARY_URL;
  Object.assign(process.env, { CLOUDINARY_URL: "", R2_ACCOUNT_ID: "a", R2_BUCKET: "b", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s", MEDIA_PUBLIC_URL: "https://media.test" });
  const { S3Client } = await import("@aws-sdk/client-s3");
  const real = S3Client.prototype.send;
  S3Client.prototype.send = function (cmd, o) {
    this.config.endpoint = async () => ({ protocol: "http:", hostname: "127.0.0.1", port: silent.address().port, path: "/" });
    return real.call(this, cmd, o);
  };
  try {
    const { putFile, removeFiles } = await import("../src/lib/storage.js");
    await assert.rejects(stops(() => putFile("blog/2026/01/abc.webp", Buffer.from("x")), 20_000), { name: /TimeoutError|AbortError/ });
    await assert.rejects(stops(() => removeFiles(["blog/2026/01/abc.webp"]), 20_000), { name: /TimeoutError|AbortError/ });
  } finally {
    S3Client.prototype.send = real;
    Object.assign(process.env, { CLOUDINARY_URL: keep, R2_BUCKET: "" });
  }
});

test("link-preview picture: one limit for both tries", async () => {
  const { readImage } = await import("../src/lib/shareImage.js");
  const at = Date.now();
  assert.equal(await stops(() => readImage("https://res.cloudinary.com/demo/image/upload/properties/pune/a.webp"), 10_000), null);
  assert.equal(limits.length, 1);
  assert.ok(Date.now() - at < 1500);
});

test("Google sign-in goes back to the login page, and an upload says the store is not answering", async () => {
  Object.assign(process.env, { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_REDIRECT_URI: "http://api.test/cb" });
  const { createApp } = await import("../src/app.js");
  const server = createApp().listen(0);
  await new Promise((ok) => server.once("listening", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const start = await realFetch(`${base}/api/account/google/start`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const Cookie = start.headers.getSetCookie().find((x) => x.startsWith("hq_oauth=")).split(";")[0];
    const r = await stops(() => realFetch(`${base}/api/account/google/callback?state=${state}&code=abc`, { redirect: "manual", headers: { Cookie } }), 10_000);
    assert.match(r.headers.get("location"), /error=google_failed/);
    assert.deepEqual(asked, ["POST oauth2.googleapis.com"]);

    const { default: db } = await import("../src/db.js");
    const { default: jwt } = await import("jsonwebtoken");
    const { default: sharp } = await import("sharp");
    db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES ('a1', 'Admin', 'admin@homiqueguide.com', '', 'admin')").run();
    const body = new FormData();
    body.append("file", new Blob([await sharp({ create: { width: 20, height: 20, channels: 3, background: "#fff" } }).png().toBuffer()]), "a.png");
    const up = await stops(() => realFetch(`${base}/api/uploads?scope=banners`, { method: "POST", headers: { Authorization: `Bearer ${jwt.sign({ sub: "a1" }, process.env.JWT_SECRET)}` }, body }), 20_000);
    assert.equal(up.status, 503);
    assert.match((await up.json()).error, /not answering/);
  } finally {
    server.closeAllConnections(); server.close();
  }
});

test("mail: gives up on a server that never greets", async () => {
  Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(silent.address().port) });
  const { default: nodemailer } = await import("nodemailer");
  const real = nodemailer.createTransport;
  let set;
  nodemailer.createTransport = (o) => real((set = { ...o, connectionTimeout: o.connectionTimeout / 100, greetingTimeout: o.greetingTimeout / 100 }));
  try {
    const { sendEmail } = await import("../src/services/email.js");
    await assert.rejects(sendEmail({ to: "someone@homiqueguide.com", subject: "s", text: "t" }), { code: "ETIMEDOUT" });
    assert.deepEqual([set.connectionTimeout, set.greetingTimeout, set.socketTimeout], [150, 150, 120_000]);
  } finally {
    nodemailer.createTransport = real;
  }
});
