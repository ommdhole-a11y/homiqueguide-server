// Email delivery (password reset links and, later, notifications).
// Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM. Without them,
// development logs the message and production reports email as unavailable.

import nodemailer from "nodemailer";
import db from "../db.js";
import { isProduction } from "../lib/security.js";
import { isUndeliverable } from "../lib/emailAddress.js";

let transport = null;

export function emailConfigured() {
  // A mailbox login without its password is not usable yet.
  if (process.env.SMTP_HOST && process.env.MAIL_FROM && (!process.env.SMTP_USER || process.env.SMTP_PASS)) return true;
  return !isProduction();
}

export function emailIsDevMode() {
  return !process.env.SMTP_HOST && !isProduction();
}

function getTransport() {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 465;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      // Silence after the mail was handed over. Kept long: giving up too early on a
      // slow server could send the same mail twice.
      socketTimeout: 120_000,
    });
  }
  return transport;
}

const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function layout(title, bodyHtml, logo = "HomiqueGuide") {
  return `<!doctype html><html><body style="margin:0;background:#F7F8FC;font-family:Arial,sans-serif;color:#17172B">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
  <table width="520" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:14px;border:1px solid #ECEAF5">
  <tr><td style="padding:28px 32px 8px;font-size:20px;font-weight:700;color:#6633EC">${logo}</td></tr>
  <tr><td style="padding:8px 32px 28px;font-size:15px;line-height:1.6">
  <h1 style="font-size:20px;margin:0 0 12px">${escape(title)}</h1>${bodyHtml}</td></tr></table>
  <p style="font-size:12px;color:#74748A;margin-top:16px">You received this because of activity on your HomiqueGuide account.</p>
  </td></tr></table></body></html>`;
}

// The admin panel lists what was sent (never the text: it may hold a code or a link).
function note(to, subject, status, error = "") {
  try {
    db.prepare("INSERT INTO mail_log (to_email, subject, status, error) VALUES (?, ?, ?, ?)").run(String(to).slice(0, 254), String(subject).slice(0, 200), status, String(error).slice(0, 200));
  } catch (e) {
    console.error("Mail list failed:", e.message);
  }
}

// Resolves to true when the mail went out, false when the address cannot receive mail.
// logAs: subject shown in the admin list when the real one holds a code.
export async function sendEmail({ to, subject, text, html, attachments, logAs = subject, from = process.env.MAIL_FROM, ...more }) {
  if (emailIsDevMode()) {
    console.log(`[dev email] To: ${to} | ${subject}\n${text}`);
    note(to, logAs, "test");
    return true;
  }
  if (!emailConfigured()) throw new Error("Email is not configured.");
  if (await isUndeliverable(to)) {
    console.warn("Email skipped: the address cannot receive mail.");
    note(to, logAs, "skipped", "The address cannot receive mail.");
    return false;
  }
  try {
    await getTransport().sendMail({ from, to, subject, text, html, attachments, ...more });
  } catch (e) {
    note(to, logAs, "failed", e.message);
    throw e;
  }
  note(to, logAs, "sent");
  return true;
}

// The receipt itself is attached, so the buyer has it without logging in.
export function sendReceiptEmail({ to, name, plan, amount, order, number, link, file, pdf, logo }) {
  const rows = [["Package", plan], ["Amount paid", amount], ["Receipt", number], ["Order", order]];
  const text = `Hi ${name},\n\nThank you. We have received your payment.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nYour receipt is attached to this email. You can also see the order here:\n${link}\n\nNeed help? Write to contact@homiqueguide.com.`;
  const html = layout("Payment received", `<p>Hi ${escape(name)},</p><p>Thank you. We have received your payment.</p>
     <table cellpadding="0" cellspacing="0" style="margin:18px 0;background:#F5F2FE;border-radius:10px;width:100%">${rows.map(([k, v]) => `<tr><td style="padding:9px 16px;font-size:14px;color:#74748A">${k}</td><td align="right" style="padding:9px 16px;font-size:14px;font-weight:700">${escape(v)}</td></tr>`).join("")}</table>
     <p>Your receipt is attached to this email.</p>
     <p style="margin:24px 0"><a href="${escape(link)}" style="background:#6633EC;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700">View my order</a></p>
     <p style="font-size:13px;color:#74748A">Need help? Write to contact@homiqueguide.com.</p>`, '<img src="cid:logo" alt="HomiqueGuide" width="140" style="display:block;border:0">');
  return sendEmail({ to, subject: `Payment received, receipt ${number} | HomiqueGuide`, text, html, attachments: [{ filename: file, content: pdf, contentType: "application/pdf" }, { filename: "logo.png", content: logo, cid: "logo" }] });
}

// A UPI payment waits until staff compare it with the bank.
export function sendPaymentToCheck(o) {
  const link = `${(process.env.ADMIN_URL || "https://admin.homiqueguide.com").replace(/\/$/, "")}/packages`;
  const text = `Order ${o.number}\nPackage: ${o.plan}\nAmount: ₹${o.amount.toLocaleString("en-IN")}\nUTR: ${o.utr}\n\nFind this amount and UTR in the bank or UPI app, then approve or reject the order: ${link}\nDo not approve from this mail alone.`;
  return sendEmail({ to: process.env.SALES_EMAIL || "sales@homiqueguide.com", subject: `Check a UPI payment: ₹${o.amount.toLocaleString("en-IN")}, ${o.number}`, text, html: layout("A UPI payment to check", text.split("\n").map((l) => `<p style="margin:6px 0">${escape(l)}</p>`).join("")) });
}

export function sendStaffInvite(to, name, code, link) {
  const text = `Hi ${name},\n\nYour login for the HomiqueGuide admin panel is ready.\nEmployee ID: ${code}\nEmail: ${to}\n\nChoose your password here (the link works once, for 2 days):\n${link}\n\nIf you did not expect this, ignore this email.`;
  const html = layout("Your HomiqueGuide employee login", `<p>Hi ${escape(name)},</p><p>Your login for the HomiqueGuide admin panel is ready.</p><p>Employee ID: <b>${escape(code)}</b><br>Email: <b>${escape(to)}</b></p><p>Choose your password. The link works once, for 2 days.</p>
     <p style="margin:24px 0"><a href="${escape(link)}" style="background:#6633EC;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700">Choose my password</a></p>
     <p style="font-size:13px;color:#74748A">If you did not expect this, ignore this email.</p>`);
  return sendEmail({ to, subject: "Your HomiqueGuide employee login", text, html });
}

export function sendPasswordResetEmail(to, name, link) {
  const text = `Hi ${name},\n\nUse this link to set a new password. It works once and expires in 30 minutes:\n${link}\n\nIf you did not ask for this, you can ignore this email; your password stays the same.`;
  const html = layout(
    "Reset your password",
    `<p>Hi ${escape(name)},</p><p>Use the button below to set a new password. It works once and expires in 30 minutes.</p>
     <p style="margin:24px 0"><a href="${escape(link)}" style="background:#6633EC;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700">Set new password</a></p>
     <p style="font-size:13px;color:#74748A">If you did not ask for this, ignore this email. Your password stays the same.</p>`
  );
  return sendEmail({ to, subject: "Reset your HomiqueGuide password", text, html });
}

// Sent once when an account is created. Passwords are stored hashed and are
// never emailed: the mail confirms the login ID and how to sign in.
export function sendWelcomeEmail({ to, name, phone, roleLabel, method, dashboardUrl }) {
  const loginUrl = `${dashboardUrl}/login`;
  const how =
    method === "google"
      ? "Sign in with the “Continue with Google” button using this Google account."
      : `Sign in with your email and the password you chose${phone ? `, or with your mobile number (${phone}) and a one-time code` : ""}. Forgot it? Use “Forgot password” on the login page.`;
  const text = `Hi ${name},\n\nWelcome to HomiqueGuide! Your ${roleLabel} account is ready.\n\nLogin ID: ${to}${phone ? `\nMobile: ${phone}` : ""}\n${how}\n\nLog in: ${loginUrl}\n\nFor your safety we never send passwords by email.`;
  const html = layout(
    "Welcome to HomiqueGuide",
    `<p>Hi ${escape(name)},</p><p>Your <strong>${escape(roleLabel)}</strong> account is ready.</p>
     <table cellpadding="0" cellspacing="0" style="margin:16px 0;background:#F7F8FC;border-radius:10px;width:100%"><tr><td style="padding:14px 16px;font-size:14px">
       <div><span style="color:#74748A">Login ID:</span> <strong>${escape(to)}</strong></div>
       ${phone ? `<div style="margin-top:4px"><span style="color:#74748A">Mobile:</span> <strong>${escape(phone)}</strong></div>` : ""}
     </td></tr></table>
     <p style="font-size:14px">${escape(how)}</p>
     <p style="margin:24px 0"><a href="${escape(loginUrl)}" style="background:#6633EC;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:700">Open my dashboard</a></p>
     <p style="font-size:13px;color:#74748A">For your safety we never send passwords by email.</p>`
  );
  return sendEmail({ to, subject: "Welcome to HomiqueGuide — your account is ready", text, html });
}

// A 6-digit code for signup or passwordless login. Valid for 5 minutes.
export function sendOtpEmail(to, code, purpose) {
  const what = purpose === "signup" ? "confirm your email and finish creating your account" : "log in to your account";
  const text = `Your HomiqueGuide code is ${code}

Use it to ${what}. It expires in 5 minutes. Do not share it with anyone.

If you did not ask for this, you can ignore this email.`;
  const html = layout(
    "Your verification code",
    `<p>Use this code to ${escape(what)}:</p>
     <p style="margin:20px 0;font-size:32px;font-weight:700;letter-spacing:8px;color:#6633EC">${escape(code)}</p>
     <p style="font-size:13px;color:#74748A">It expires in 5 minutes. Never share it with anyone, including HomiqueGuide staff. If you did not ask for this, ignore this email.</p>`
  );
  return sendEmail({ to, subject: `${code} is your HomiqueGuide code`, logAs: "Your HomiqueGuide code", text, html });
}
