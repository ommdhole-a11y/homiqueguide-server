// Official WhatsApp Cloud API, called directly. Incoming messages are free;
// each number gets 1,000 free service replies a month (Meta, from 1 Oct 2026),
// so replies are few, combined, and stop at the limit.
import crypto from "crypto";
import db from "../db.js";
import { hashSecret, safeEqual, audit } from "./security.js";
import { refreshListing } from "./trust/index.js";

const env = (k) => (process.env[k] || "").trim();
// Replies a month: the free 1,000, or more when WA_MONTHLY_LIMIT allows paid ones.
export const waLimits = () => {
  const limit = Math.max(1, Number(env("WA_MONTHLY_LIMIT")) || 1000);
  return { limit, soft: Math.floor(limit * 0.9), hard: Math.floor(limit * 0.99) };
};
export const waReady = () => Boolean(env("WA_PHONE_ID") && env("WA_TOKEN") && env("WA_APP_SECRET") && env("WA_VERIFY_TOKEN"));
// WA_RECEIPTS=on sends payment receipts while the bot and all other messages stay off
// (their token is then kept as WA_TOKEN_OFF).
const token = () => env("WA_TOKEN") || (env("WA_RECEIPTS") === "on" ? env("WA_TOKEN_OFF") : "");
export const receiptsReady = () => Boolean(env("WA_PHONE_ID") && token());
const graph = (p) => `https://graph.facebook.com/${env("WA_GRAPH_VERSION") || "v23.0"}/${p}`;
export const SITE = () => (process.env.SITE_URL || "https://homiqueguide.com").replace(/\/$/, "");
export const DASH = () => (process.env.DASHBOARD_URL || "http://localhost:5174").replace(/\/$/, "");
const month = () => new Date().toISOString().slice(0, 7);
export const waSent = () => db.prepare("SELECT sent FROM wa_usage WHERE month = ?").get(month())?.sent || 0;

export function validSignature(raw, header) {
  if (!env("WA_APP_SECRET") || !raw) return false;
  return safeEqual(String(header || ""), `sha256=${crypto.createHmac("sha256", env("WA_APP_SECRET")).update(raw).digest("hex")}`);
}

async function send(to, content) {
  if (!waReady() || waSent() >= waLimits().hard) return false;
  // Counted before sending, so a slow reply can never pass the limit.
  db.prepare("INSERT INTO wa_usage (month, sent) VALUES (?, 1) ON CONFLICT(month) DO UPDATE SET sent = sent + 1").run(month());
  try {
    const r = await fetch(graph(`${env("WA_PHONE_ID")}/messages`), {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env("WA_TOKEN")}` },
      body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace("+", ""), ...content }), signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) {
      const e = (await r.json().catch(() => ({}))).error;
      throw new Error(`HTTP ${r.status}${e?.code ? ` (${e.code})` : ""}`);
    }
    return (await r.json().catch(() => ({}))).messages?.[0]?.id || true;
  } catch (e) {
    console.error("WhatsApp send failed:", e.message);
    return false;
  }
}

// A Graph API call about our account. body: sent as a POST. Throws Meta's own message.
export async function graphCall(path, body) {
  const r = await fetch(graph(path), {
    method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(String(j.error?.error_user_msg || j.error?.message || `HTTP ${r.status}`).slice(0, 300)), { code: j.error?.code });
  return j;
}

// A paid, approved template: the only thing WhatsApp allows outside a chat the
// person opened. Not part of the free replies. Returns { id } or { error, code }.
export async function sendTemplate(to, name, params, url = "") {
  const text = (t) => ({ type: "text", text: t });
  try {
    const j = await graphCall(`${env("WA_PHONE_ID")}/messages`, {
      messaging_product: "whatsapp", to: to.replace("+", ""), type: "template",
      template: {
        name, language: { code: "en" },
        components: [...(params.length ? [{ type: "body", parameters: params.map(text) }] : []), ...(url ? [{ type: "button", sub_type: "url", index: "0", parameters: [text(url)] }] : [])],
      },
    });
    return j.messages?.[0]?.id ? { id: j.messages[0].id } : { error: "No answer from WhatsApp" };
  } catch (e) {
    return { error: e.message.slice(0, 200), code: e.code };
  }
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
export const sendText = (to, body) => send(to, { type: "text", text: { body: body.slice(0, 4000), preview_url: false } });
// Up to three buttons: [[id, label]]. image: a public JPEG shown on top.
export const sendButtons = (to, body, buttons, image = "") => send(to, {
  type: "interactive",
  interactive: {
    type: "button", ...(image ? { header: { type: "image", image: { link: image } } } : {}), body: { text: cut(body, 1024) },
    action: { buttons: buttons.slice(0, 3).map(([id, label]) => ({ type: "reply", reply: { id, title: cut(label, 20) } })) },
  },
});
// A text with one link button. Free inside an open chat; needs no approval.
export const sendLink = (to, body, label, url, footer) => send(to, url ? {
  type: "interactive",
  interactive: { type: "cta_url", body: { text: cut(body, 1024) }, footer: { text: footer }, action: { name: "cta_url", parameters: { display_text: cut(label, 20), url } } },
} : { type: "text", text: { body: `${body}\n\n${footer}`, preview_url: false } });
// A PDF with a text under it. Free inside an open chat.
export async function sendPdf(to, pdf, filename, caption) {
  if (!waReady() || waSent() >= waLimits().hard) return false;
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", "application/pdf");
  form.append("file", new Blob([pdf], { type: "application/pdf" }), filename);
  try {
    const r = await fetch(graph(`${env("WA_PHONE_ID")}/media`), { method: "POST", headers: { Authorization: `Bearer ${env("WA_TOKEN")}` }, body: form, signal: AbortSignal.timeout(20_000) });
    const { id } = await r.json().catch(() => ({}));
    if (!r.ok || !id) throw new Error(`HTTP ${r.status}`);
    return send(to, { type: "document", document: { id, filename, caption: cut(caption, 1024) } });
  } catch (e) {
    console.error("WhatsApp file upload failed:", e.message);
    return false;
  }
}
// A list of up to ten choices: [[id, label, small text]].
export const sendList = (to, body, button, rows) => send(to, {
  type: "interactive",
  interactive: {
    type: "list", body: { text: cut(body, 4096) },
    action: { button: cut(button, 20), sections: [{ title: "Chuniye", rows: rows.slice(0, 10).map(([id, label, more]) => ({ id: id.slice(0, 200), title: cut(label, 24), ...(more ? { description: cut(more, 72) } : {}) })) }] },
  },
});

// They wrote to us in the last 24 hours, so a reply is free.
export function chatOpen(phone, now = Date.now()) {
  const at = phone && db.prepare("SELECT last_in_at FROM wa_contacts WHERE phone = ?").get(phone)?.last_in_at;
  return Boolean(at) && now - Date.parse(at) < 23.5 * 3600_000;
}
// News for someone who wrote to us in the last 24 hours. Outside that window
// WhatsApp allows only paid templates, so nothing is sent.
export function sendIfOpen(phone, body) {
  return chatOpen(phone) && waSent() < waLimits().soft ? sendText(phone, body) : Promise.resolve(false);
}

// A photo or voice note someone sent us.
export async function media(id, maxBytes = 8e6) {
  const h = { Authorization: `Bearer ${env("WA_TOKEN")}` };
  const meta = await (await fetch(graph(encodeURIComponent(id)), { headers: h, signal: AbortSignal.timeout(15_000) })).json();
  // Our token goes only to Meta's own download host.
  if (!/^https:\/\/([\w-]+\.)*(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)\//.test(meta.url || "")) throw new Error("Unexpected media address");
  if (meta.file_size > maxBytes) throw new Error("File too large");
  const r = await fetch(meta.url, { headers: h, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`Download HTTP ${r.status}`);
  return { buffer: Buffer.from(await r.arrayBuffer()), mime: meta.mime_type || "audio/ogg" };
}

// ------------------------------------------------ phone check by incoming message

const CODE_MS = 10 * 60_000;
export function startPhoneCheck(user) {
  const code = String(crypto.randomInt(100000, 1000000));
  db.prepare("DELETE FROM phone_verifications WHERE user_id = ? AND used_at IS NULL").run(user.id);
  db.prepare("INSERT INTO phone_verifications (id, user_id, code_hash, phone, expires_at) VALUES (?, ?, ?, ?, ?)").run(crypto.randomUUID(), user.id, hashSecret(`wa:${user.phone}:${code}`), user.phone, new Date(Date.now() + CODE_MS).toISOString());
  return { code, link: `https://wa.me/${env("WA_NUMBER").replace(/\D/g, "")}?text=${encodeURIComponent(`VERIFY-${code}`)}`, expiresInMinutes: 10 };
}

// The message must come from the same number as the account. WhatsApp vouches
// for the sender, so a match proves the number.
export function finishPhoneCheck(from, code) {
  const row = db.prepare("SELECT * FROM phone_verifications WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?").get(hashSecret(`wa:${from}:${code}`), new Date().toISOString());
  if (!row) return false;
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND phone = ? AND deleted_at IS NULL").get(row.user_id, from);
  if (!user) return false;
  db.transaction(() => {
    db.prepare("UPDATE phone_verifications SET used_at = datetime('now') WHERE id = ?").run(row.id);
    db.prepare("UPDATE users SET phone_verified = 1, updated_at = datetime('now') WHERE id = ?").run(user.id);
  })();
  audit(null, "account.phone_verified_whatsapp", { actorId: user.id });
  for (const p of db.prepare("SELECT id FROM properties WHERE owner_user_id = ? AND deleted_at IS NULL").all(user.id)) refreshListing(p.id);
  return true;
}
