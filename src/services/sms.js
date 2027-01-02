// SMS delivery for OTPs. Pick a provider with SMS_PROVIDER:
//   console – development only: the code is written to the server log
//   msg91   – MSG91 OTP template (India, needs DLT-approved template)
//   twilio  – Twilio Messages API
// Nothing is sent, and OTP features report as unavailable, until a real
// provider is configured in production.

import { isProduction } from "../lib/security.js";

// A code sent just before this runs out still works: it is saved before sending.
const SMS_LIMIT = 10_000;

const provider = () => (process.env.SMS_PROVIDER || "").toLowerCase();

export function smsConfigured() {
  const p = provider();
  if (p === "msg91") return Boolean(process.env.MSG91_AUTH_KEY && process.env.MSG91_OTP_TEMPLATE_ID);
  if (p === "twilio")
    return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
  if (p === "console") return !isProduction();
  return false;
}

// True when codes are only logged (local development and automated tests).
export function smsIsDevMode() {
  return provider() === "console" && !isProduction();
}

export async function sendOtpSms(phone, code) {
  const p = provider();
  if (!smsConfigured()) throw new Error("SMS provider is not configured.");

  if (p === "console") {
    console.log(`[dev SMS] OTP for ${phone}: ${code}`);
    return;
  }

  if (p === "msg91") {
    // MSG91 OTP template: the template must contain the ##OTP## variable.
    const url = new URL("https://control.msg91.com/api/v5/otp");
    url.searchParams.set("template_id", process.env.MSG91_OTP_TEMPLATE_ID);
    url.searchParams.set("mobile", phone.replace(/^\+/, ""));
    url.searchParams.set("otp", code);
    const res = await fetch(url, {
      method: "POST",
      headers: { authkey: process.env.MSG91_AUTH_KEY, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(SMS_LIMIT),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.type === "error") throw new Error(`MSG91 error: ${body.message || res.status}`);
    return;
  }

  if (p === "twilio") {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        To: phone,
        From: process.env.TWILIO_FROM,
        Body: `${code} is your HomiqueGuide verification code. It expires in 5 minutes. Do not share it.`,
      }),
      signal: AbortSignal.timeout(SMS_LIMIT),
    });
    if (!res.ok) throw new Error(`Twilio error: ${res.status}`);
  }
}
