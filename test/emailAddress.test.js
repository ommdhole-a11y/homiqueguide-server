// Mail must not go to addresses that cannot receive it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emailAddressProblem, isUndeliverable } from "../src/lib/emailAddress.js";

const failing = (code) => ({ resolveMx: async () => { throw Object.assign(new Error(code), { code }); } });
const mx = (...exchange) => ({ resolveMx: async () => exchange.map((e) => ({ exchange: e, priority: 5 })) });

test("Gmail names that cannot exist are refused, real ones pass", () => {
  for (const e of ["user1@gmail.com", "fhh@gmail.com", "ab_cdef@gmail.com", "abc+longtag@gmail.com"]) assert.ok(emailAddressProblem(e), e);
  for (const e of ["asha.verma@gmail.com", "reparv5@gmail.com", "asha.verma+homes@gmail.com", "om@homiqueguide.com"]) assert.equal(emailAddressProblem(e), null, e);
});

test("only domains that certainly take no mail are skipped", async () => {
  assert.equal(await isUndeliverable("a@shop.in", mx("mx1.shop.in")), false);
  assert.equal(await isUndeliverable("a@shop.in", mx("")), true);
  assert.equal(await isUndeliverable("a@nosuch.in", failing("ENOTFOUND")), true);
  assert.equal(await isUndeliverable("a@shop.in", failing("ENODATA")), false);
  assert.equal(await isUndeliverable("a@shop.in", failing("ETIMEOUT")), false);
  assert.equal(await isUndeliverable("deleted-1@deleted.invalid", mx("x")), true);
  assert.equal(await isUndeliverable("a@example.com", mx("x")), true);
});

test("sendEmail skips a bad address and still sends to a good one", async () => {
  // Port 1 refuses connections, so a real attempt fails and a skipped one does not.
  Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: "1", MAIL_FROM: "t@homiqueguide.com" });
  const { sendEmail } = await import("../src/services/email.js");
  assert.equal(await sendEmail({ to: "user1@gmail.com", subject: "s", text: "t" }), false);
  await assert.rejects(sendEmail({ to: "asha.verma@gmail.com", subject: "s", text: "t" }), /ECONNREFUSED/);
});

test("signup and email codes refuse an impossible Gmail address", async () => {
  const fs = await import("fs"), os = await import("os"), path = await import("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hq-mail-"));
  Object.assign(process.env, { DATA_DIR: dir, JWT_SECRET: "test-secret-that-is-long-enough-for-checks-123456", NODE_ENV: "test" });
  const { createApp } = await import("../src/app.js");
  const { default: db } = await import("../src/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const post = async (url, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: "POST", headers: { "Content-Type": "application/json", "x-hq-client": "1" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  try {
    const code = await post("/api/account/otp/email/send", { email: "user1@gmail.com", purpose: "signup" });
    assert.equal(code.status, 400);
    assert.match(code.body.error, /Gmail address does not exist/);
    const up = await post("/api/account/register", { name: "Test User", email: "fhh@gmail.com" });
    assert.equal(up.status, 400);
    assert.match(up.body.fields.email, /Gmail address does not exist/);
  } finally {
    server.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
