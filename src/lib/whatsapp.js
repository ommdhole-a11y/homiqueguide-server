// Official WhatsApp Cloud API, called directly. Incoming messages are free;
// each number gets 1,000 free service replies a month (Meta, from 1 Oct 2026),
// so replies are few, combined, and stop at the limit.
import crypto from "crypto";
import db from "../db.js";
import { hashSecret, safeEqual, audit } from "./security.js";
import { smartSearch } from "./search.js";
import { parseQuery } from "./queryParser.js";
import { transcribe } from "./ai/router.js";
import { readFields, insertListing } from "./listingWrite.js";
import { refreshListing } from "./trust/index.js";
import { inr } from "./alerts.js";

const env = (k) => (process.env[k] || "").trim();
export const WA_SOFT = 900;
export const WA_HARD = 990;
export const waReady = () => Boolean(env("WA_PHONE_ID") && env("WA_TOKEN") && env("WA_APP_SECRET") && env("WA_VERIFY_TOKEN"));
const graph = (p) => `https://graph.facebook.com/${env("WA_GRAPH_VERSION") || "v23.0"}/${p}`;
const SITE = () => (process.env.SITE_URL || "https://homiqueguide.com").replace(/\/$/, "");
const DASH = () => (process.env.DASHBOARD_URL || "http://localhost:5174").replace(/\/$/, "");
const month = () => new Date().toISOString().slice(0, 7);
export const waSent = () => db.prepare("SELECT sent FROM wa_usage WHERE month = ?").get(month())?.sent || 0;

export function validSignature(raw, header) {
  if (!env("WA_APP_SECRET") || !raw) return false;
  return safeEqual(String(header || ""), `sha256=${crypto.createHmac("sha256", env("WA_APP_SECRET")).update(raw).digest("hex")}`);
}

export async function sendText(to, body) {
  if (!waReady() || waSent() >= WA_HARD) return false;
  // Counted before sending, so a slow reply can never pass the limit.
  db.prepare("INSERT INTO wa_usage (month, sent) VALUES (?, 1) ON CONFLICT(month) DO UPDATE SET sent = sent + 1").run(month());
  try {
    const r = await fetch(graph(`${env("WA_PHONE_ID")}/messages`), {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env("WA_TOKEN")}` },
      body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace("+", ""), type: "text", text: { body: body.slice(0, 4000), preview_url: false } }), signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return true;
  } catch (e) {
    console.error("WhatsApp send failed:", e.message);
    return false;
  }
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

// ------------------------------------------------ bot

const wantsToList = (t) => /(bech(na|ni|ne)|sell|rent (pe|par|out)|kiraye? (pe|par) (dena|deni)|list (my|karna|kar do)|post (my|property)|listing (banao|banani|dalo|daalna)|बेचना|किराये पर देना)/i.test(t);

export function draftFromText(text) {
  const f = parseQuery(text);
  const purpose = /rent|kiray|किराय/i.test(text) ? "rent" : "sale";
  const sq = /(\d[\d,]*)\s*(?:sq\.?\s*(?:ft|feet)|sqft|square feet)/i.exec(text);
  return { purpose, category: f.category || "residential", type: f.type || undefined, bhk: f.bhk, price: f.maxPrice || f.minPrice, city: f.city, locality: f.locality, furnishing: f.furnishing, carpetArea: sq ? Number(sq[1].replace(/,/g, "")) : null };
}

async function media(id) {
  const h = { Authorization: `Bearer ${env("WA_TOKEN")}` };
  const meta = await (await fetch(graph(encodeURIComponent(id)), { headers: h, signal: AbortSignal.timeout(15_000) })).json();
  // Our token goes only to Meta's own download host.
  if (!/^https:\/\/([\w-]+\.)*(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)\//.test(meta.url || "")) throw new Error("Unexpected media address");
  if (meta.file_size > 8e6) throw new Error("Voice note too long");
  const r = await fetch(meta.url, { headers: h, signal: AbortSignal.timeout(30_000) });
  return { buffer: Buffer.from(await r.arrayBuffer()), mime: meta.mime_type || "audio/ogg" };
}

export async function handleMessage(msg) {
  if (!msg?.id || !db.prepare("INSERT OR IGNORE INTO wa_messages (id) VALUES (?)").run(msg.id).changes) return; // Meta repeats deliveries
  const from = `+${String(msg.from).replace(/\D/g, "")}`;
  db.prepare("INSERT INTO wa_contacts (phone, last_in_at) VALUES (?, ?) ON CONFLICT(phone) DO UPDATE SET last_in_at = excluded.last_in_at").run(from, new Date().toISOString());
  let text = msg.text?.body || "";
  const code = /VERIFY-(\d{6})\b/i.exec(text);
  if (code) return void finishPhoneCheck(from, code[1]); // no reply: the website shows the result

  const today = db.prepare("INSERT INTO usage_limits (day, who, kind, n) VALUES (date('now'), ?, 'wa', 1) ON CONFLICT(day, who, kind) DO UPDATE SET n = n + 1 RETURNING n").get(from).n;
  if (today > 20) return;
  if (waSent() >= WA_SOFT) return void (today === 1 && (await sendText(from, `Ghar dekhne ke liye website kholiye: ${SITE()}/properties`)));

  const c = db.prepare("SELECT draft FROM wa_contacts WHERE phone = ?").get(from);
  const user = db.prepare("SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL AND status = 'active'").get(from);
  if (c.draft && /^\s*(haan|han|ha|yes|ok|confirm|हाँ|हां)\b/i.test(text) && user) {
    const { v, errors } = readFields(JSON.parse(c.draft));
    db.prepare("UPDATE wa_contacts SET draft = '' WHERE phone = ?").run(from);
    if (Object.keys(errors).length) return void (await sendText(from, `Kuch details sahi nahi thi. Website par listing banaiye: ${DASH()}/properties/new`));
    const agent = db.prepare("SELECT 1 FROM user_roles WHERE user_id = ? AND role IN ('agent','broker')").get(user.id);
    const id = insertListing(v, { owner: user.id, listedBy: agent ? "agent" : "owner", createdBy: user.id });
    audit(null, "property.created", { actorId: user.id, entity: "property", entityId: id, meta: { by: "whatsapp" } });
    return void (await sendText(from, `Draft ban gaya. Ab photo jodkar review ke liye bhejiye: ${DASH()}/properties/${id}`));
  }
  if (msg.type === "audio") {
    const a = await media(msg.audio?.id).catch(() => null);
    text = (a && (await transcribe(a.buffer, a.mime))) || "";
    if (!text) return void (await sendText(from, "Voice note samajh nahi aaya. Kripya likh kar bhejiye, jaise: Nagpur 2BHK rent 15k"));
  }
  if (!text.trim()) return;
  if (wantsToList(text)) {
    if (!user) return void (await sendText(from, `Listing ke liye pehle isi number se free account banaiye: ${DASH()}/register`));
    const d = draftFromText(text);
    db.prepare("UPDATE wa_contacts SET draft = ? WHERE phone = ?").run(JSON.stringify(d), from);
    return void (await sendText(from, `Maine yeh samjha:\n${d.purpose === "rent" ? "Rent" : "Sale"}${d.bhk != null ? `, ${d.bhk} BHK` : ""}\nJagah: ${[d.locality, d.city].filter(Boolean).join(", ") || "nahi mili"}\nPrice: ${d.price ? inr(d.price) : "nahi mili"}\n${d.carpetArea ? `Area: ${d.carpetArea} sq ft\n` : ""}\nSahi hai to HAAN likhiye. Baaki details aap website par jod sakte hain.`));
  }
  const r = await smartSearch(text, {}, { limit: 3 });
  await sendText(from, r.items.length
    ? `${r.total} ghar mile:\n\n${r.items.map(({ p }, i) => `${i + 1}. ${p.title}\n${p.price ? inr(p.price) : "Price on request"}${p.purpose === "rent" ? "/month" : ""} | Trust ${p.trust_score}/100\n${SITE()}/properties/${p.slug}`).join("\n\n")}\n\nVisit website se book hogi. Visit se pehle koi paisa mat bhejiye.`
    : `Abhi koi ghar nahi mila. City, BHK aur budget likhiye, jaise: Nagpur 2BHK rent 15k. Sab listings: ${SITE()}/properties`);
}
