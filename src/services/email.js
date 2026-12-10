// Email delivery (password reset links and, later, notifications).
// Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM. Without them,
// development logs the message and production reports email as unavailable.

import nodemailer from "nodemailer";
import { isProduction } from "../lib/security.js";

let transport = null;

export function emailConfigured() {
  if (process.env.SMTP_HOST && process.env.MAIL_FROM) return true;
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
    });
  }
  return transport;
}

const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function layout(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#F7F8FC;font-family:Arial,sans-serif;color:#17172B">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
  <table width="520" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:14px;border:1px solid #ECEAF5">
  <tr><td style="padding:28px 32px 8px;font-size:20px;font-weight:700;color:#6633EC">HomiqueGuide</td></tr>
  <tr><td style="padding:8px 32px 28px;font-size:15px;line-height:1.6">
  <h1 style="font-size:20px;margin:0 0 12px">${escape(title)}</h1>${bodyHtml}</td></tr></table>
  <p style="font-size:12px;color:#74748A;margin-top:16px">You received this because of activity on your HomiqueGuide account.</p>
  </td></tr></table></body></html>`;
}

export async function sendEmail({ to, subject, text, html }) {
  if (emailIsDevMode()) {
    console.log(`[dev email] To: ${to} | ${subject}\n${text}`);
    return;
  }
  if (!emailConfigured()) throw new Error("Email is not configured.");
  await getTransport().sendMail({ from: process.env.MAIL_FROM, to, subject, text, html });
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
