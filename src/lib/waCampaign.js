// WhatsApp messages we start ourselves: welcome, unfinished listing or package,
// homes near one they viewed, the weekly messages and staff campaigns.
//
// Only people who agreed get a message (wa_optin). In free mode, the default, it
// goes only inside a chat they opened in the last 24 hours and costs nothing. In
// paid mode it is an approved template that Meta charges for. Each message waits
// in wa_outbox and is checked again just before it goes.
import { nanoid } from "nanoid";
import db from "../db.js";
import { getConfig } from "./config.js";
import { inr } from "./alerts.js";
import { cleanString, normalizePhone } from "./validate.js";
import { invoiceFile, invoicePdf } from "./invoicePdf.js";
import { SITE, DASH, receiptsReady, waReady, waSent, waLimits, chatOpen, sendLink, sendPdf, sendTemplate, graphCall } from "./whatsapp.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const sqlTime = (ms) => iso(ms).replace("T", " ").slice(0, 19); // same form as datetime('now')
const ist = (now) => new Date(now + 5.5 * HOUR);
const first = (name) => cleanString(name, 80).split(/\s+/)[0].slice(0, 30) || "ji";
const line = (s, n = 120) => cleanString(s, n).replace(/\s+/g, " ") || "-";
const indian = (phone) => /^\+91[6-9]\d{9}$/.test(phone || "");

// ------------------------------------------------ templates

export const STOP_LABEL = "Updates band karo";
const FOOTER = "HomiqueGuide. Band karne ke liye STOP likhiye.";
export const freeMode = () => getConfig("wa_auto").mode !== "paid";
// {{1}} is always the first name. Meta does not allow a variable at either end.
const week = (body, label, url, who = "all") => ({ body, url: [label, url], who, weekly: true });
export const TEMPLATES = () => ({
  // About the person's own purchase, so it is not marketing and has no STOP button.
  hg_receipt: {
    utility: true,
    body: "Namaste {{1}}, aapka payment mil gaya hai. Dhanyavaad!\n\nPackage: {{2}}\nAmount: {{3}}\nReceipt: {{4}}\n\nApni receipt neeche ke button se download kijiye. Koi sawaal ho to isi chat mein likhiye.",
    url: ["Receipt dekhiye", `${DASH()}/orders/{{1}}`], example: ["Rahul", "Premium", "₹24,999", "HQR/26-27/000012", "abc123"],
  },
  hg_welcome: {
    body: "Namaste {{1}}, HomiqueGuide mein aapka swagat hai!\n\nAapka account ban gaya hai. Ab aap ghar dhoondh sakte hain, ya apni property free mein list kar sakte hain.\n\nKoi bhi sawaal ho to isi chat mein likhiye, hamara assistant turant madad karega.",
    url: ["Account kholiye", `${DASH()}/`], menu: true,
  },
  hg_listing_draft: {
    body: "Namaste {{1}}, aapki property bas thodi si door hai live hone se!\n\n{{2}}\n\nAapne jo details bhari thi woh save hain. Jahan chhoda tha, wahin se poora kijiye. Listing bilkul free hai.",
    url: ["Listing poori karein", `${DASH()}/properties/{{1}}`], example: ["Rahul", "2 BHK Apartment, Baner, Pune", "abc123"],
  },
  hg_nearby: {
    body: "Namaste {{1}}, aapne {{2}} mein property dekhi thi. Usi ke aas paas yeh bhi dekhiye:\n\n{{3}}\nPrice: {{4}}\n\nPhotos aur poori details neeche hain. Pasand aaye to seedha owner se baat kijiye.",
    url: ["Property dekhiye", `${SITE()}/properties/{{1}}`], example: ["Rahul", "Baner, Pune", "2 BHK Apartment for sale in Baner", "₹65 lakh", "2-bhk-apartment-baner-pune"],
  },
  hg_package: {
    body: "Namaste {{1}}, aapne {{2}} package dekha tha, par woh poora nahi hua.\n\nKoi sawaal tha ya kuch samajh nahi aaya? Isi chat mein pooch lijiye. Aage badhna ho to neeche se wahin pahunch jayenge.",
    url: ["Package dekhiye", `${DASH()}/packages`], example: ["Rahul", "Seller Boost"],
  },
  hg_listing_live: {
    body: "Namaste {{1}}, badhai ho! Aapki property live hai:\n\n{{2}}\n\nJaldi deal karni ho to aapke liye yeh package sahi rahega: {{3}}.\n\nLena zaroori nahi hai, aapki free listing chalti rahegi.",
    url: ["Package dekhiye", `${DASH()}/properties?promote={{1}}`], example: ["Rahul", "2 BHK Apartment, Baner, Pune", "Premium Promotion, ₹999 for 30 days", "abc123"],
  },
  hg_week_chai: week("Suniye {{1}}, chai ban gayi?\n\nEk cup chai jitni der mein apne sheher ke ghar dekh lijiye. Ghoomna sofe se, pasand dil se.", "Ghar dekhiye", `${SITE()}/properties`),
  hg_week_rent: week("Ek sawaal {{1}}: har mahine ki pehli tareekh ko sabse zyada khush kaun hota hai? Makaan malik!\n\nIs baar hisaab laga kar dekhiye: rent achha hai ya apne ghar ki EMI. Do minute ka kaam hai.", "EMI nikaliye", `${SITE()}/calculators`, "buyer"),
  hg_week_empty: week("Suniye {{1}}, khaali ghar bhi kuch kehta hai: mujhe rent par de do!\n\nGhar, plot ya dukaan khaali hai to HomiqueGuide par free mein list kijiye. Photos isi chat mein bhej kar bhi listing ho jati hai.", "Free listing", `${DASH()}/properties/new`),
  hg_week_mom: week("Arre {{1}}, mummy ne phir poocha kya: apna ghar kab le rahe ho?\n\nJawab hum dhoondhne mein madad karenge. City aur budget isi chat mein likhiye, jaise: Pune 2BHK 60 lakh.", "Ghar dekhiye", `${SITE()}/properties`, "buyer"),
  hg_week_photo: week("Pata hai {{1}}, ghar bhi selfie jaisa hai: achhi photo, zyada likes!\n\nDin ki roshni mein hall, kitchen aur bedroom ki saaf photos daaliye. Achhi photos wali listing par log zyada rukte hain.", "Meri listings", `${DASH()}/properties`, "seller"),
  hg_week_safe: week("Namaste {{1}}, ek chhoti si baat jo bade nuksaan se bacha sakti hai:\n\nGhar dekhe bina koi token ya advance mat dijiye, chahe deal kitni bhi achhi lage. Aisi hi aur baatein hamari safety guide mein hain.", "Safety guide", `${SITE()}/safety-guide`),
});
const vars = (s) => new Set(s.match(/\{\{\d+\}\}/g) || []).size;

function toMeta(name, t) {
  const n = vars(t.body);
  const ex = t.example || ["Rahul"];
  const [label, url] = t.url || [];
  return {
    name, language: "en", category: t.utility ? "UTILITY" : "MARKETING",
    components: [
      { type: "BODY", text: t.body, ...(n ? { example: { body_text: [ex.slice(0, n)] } } : {}) },
      { type: "FOOTER", text: t.utility ? "HomiqueGuide" : FOOTER },
      { type: "BUTTONS", buttons: [
        ...(url ? [{ type: "URL", text: label, url, ...(vars(url) ? { example: [url.replace("{{1}}", ex[n])] } : {}) }] : []),
        ...(t.menu ? [{ type: "QUICK_REPLY", text: "Menu" }] : []),
        ...(t.utility ? [] : [{ type: "QUICK_REPLY", text: STOP_LABEL }]),
      ] },
    ],
  };
}

const store = (key, value) => db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, JSON.stringify(value));
const stored = (key, none) => JSON.parse(db.prepare("SELECT value FROM app_config WHERE key = ?").get(key)?.value || JSON.stringify(none));
export const templates = () => stored("wa_templates", {});
export const health = () => stored("wa_health", { ready: false, problems: [], checkedAt: "" });
const waba = () => (process.env.WA_WABA_ID || "").trim();

// What Meta says now: which templates are approved and whether we may send.
export async function syncMeta() {
  if (!receiptsReady() || !waba()) return;
  const list = await graphCall(`${waba()}/message_templates?fields=name,status,category,rejected_reason,components&limit=200`);
  store("wa_templates", Object.fromEntries(list.data.filter((t) => /^hgc?_/.test(t.name)).map((t) => {
    const buttons = t.components.find((c) => c.type === "BUTTONS")?.buttons || [];
    return [t.name, { status: t.status, category: t.category, reason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : "", body: t.components.find((c) => c.type === "BODY")?.text || "", url: buttons.find((b) => b.type === "URL")?.url || "" }];
  })));
  const h = (await graphCall(`${process.env.WA_PHONE_ID.trim()}?fields=health_status,messaging_limit_tier,quality_rating`));
  // Calling problems are listed there too; we only send messages.
  const bad = (h.health_status?.entities || []).filter((e) => e.can_send_message !== "AVAILABLE");
  store("wa_health", {
    ready: h.health_status?.can_send_message !== "BLOCKED", tier: h.messaging_limit_tier || "", quality: h.quality_rating || "", checkedAt: iso(),
    problems: bad.flatMap((e) => (e.errors || []).filter((x) => !/calling|SIP/i.test(x.error_description)).map((x) => ({ code: x.error_code, text: x.error_description, blocks: e.can_send_message === "BLOCKED" }))),
  });
}

// Sends the built-in templates Meta does not have yet for approval.
export async function submitTemplates(only = null) {
  await syncMeta();
  const have = templates();
  const out = [];
  for (const [name, t] of Object.entries(TEMPLATES())) {
    if (have[name] || (only && !only.includes(name))) continue;
    try {
      await graphCall(`${waba()}/message_templates`, toMeta(name, t));
      out.push({ name, ok: true });
    } catch (e) {
      out.push({ name, ok: false, error: e.message });
    }
  }
  await syncMeta();
  return out;
}

// A message staff wrote. {name} becomes the person's first name.
export function checkCustom({ title, body, label, link }) {
  const text = String(body || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
  if (cleanString(title, 40).length < 3) return { error: "Give the message a short name." };
  if (text.length < 20 || text.length > 900) return { error: "Write 20 to 900 letters." };
  if (/\{(?!name\})/.test(text) || /(^|[^{])\{\{/.test(text)) return { error: "Only {name} can be used as a blank." };
  if ((text.match(/\{name\}/g) || []).length > 1) return { error: "Use {name} once." };
  if (/^\{name\}|\{name\}\W*$/.test(text)) return { error: "Meta does not allow {name} at the very start or end. Write a word before and after it, like “Namaste {name}, ...”." };
  if (/\n{3,}/.test(text)) return { error: "Leave at most one empty line." };
  if (link && !/^https:\/\/([\w-]+\.)*homiqueguide\.com(\/[^\s{}]*)?$/.test(link)) return { error: "The link must be a homiqueguide.com page starting with https://" };
  if (link && (!cleanString(label, 25) || String(label).length > 25)) return { error: "Write the button text (up to 25 letters)." };
  return { t: { body: text.replace("{name}", "{{1}}"), url: link ? [cleanString(label, 25), link] : null } };
}
export async function createCustom(input) {
  const { error, t } = checkCustom(input);
  if (error) return { error };
  const name = `hgc_${cleanString(input.title, 40).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "message"}_${Date.now().toString(36)}`;
  await graphCall(`${waba()}/message_templates`, toMeta(name, t));
  await syncMeta();
  return { name };
}
// Templates a campaign can use: at most the name to fill in, and a fixed link.
export const forCampaign = (t) => t?.status === "APPROVED" && vars(t.body) <= 1 && !vars(t.url || "");

// ------------------------------------------------ who agreed

export const optedIn = (phone) => Boolean(phone && db.prepare("SELECT 1 FROM wa_optin WHERE phone = ? AND opted_out_at IS NULL").get(phone));
export function optIn(phone, { userId = null, name = "", source, note = "" }) {
  if (!phone) return;
  db.prepare(`INSERT INTO wa_optin (phone, user_id, name, source, note, opted_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(phone) DO UPDATE SET user_id = COALESCE(excluded.user_id, user_id), name = excluded.name, source = excluded.source, note = excluded.note, opted_at = excluded.opted_at, opted_out_at = NULL`).run(phone, userId, cleanString(name, 80), source, cleanString(note, 200), iso());
}
// Kept as a "do not message" entry, so a later Excel upload cannot undo it.
export function optOut(phone) {
  if (!phone) return;
  db.prepare("INSERT INTO wa_optin (phone, source, opted_at, opted_out_at) VALUES (?, 'stop', '', ?) ON CONFLICT(phone) DO UPDATE SET opted_out_at = excluded.opted_out_at, name = '', user_id = NULL").run(phone, iso());
  db.prepare("UPDATE wa_outbox SET status = 'cancelled', error = 'Turned updates off' WHERE phone = ? AND status = 'queued'").run(phone);
}
// The number no longer belongs to this account, or the account is deleted.
export function forget(phone, userId) {
  if (phone) {
    db.prepare("DELETE FROM wa_optin WHERE phone = ? AND opted_out_at IS NULL").run(phone);
    db.prepare("DELETE FROM wa_outbox WHERE phone = ?").run(phone);
  }
  if (userId) for (const t of ["user_views", "package_intents"]) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(userId);
}

// ------------------------------------------------ what people did

export const sawProperty = (userId, propertyId) => db.prepare("INSERT INTO user_views (user_id, property_id, last_at) VALUES (?, ?, ?) ON CONFLICT(user_id, property_id) DO UPDATE SET last_at = excluded.last_at").run(userId, propertyId, iso());
export const openedPackage = (userId, code) => db.prepare("INSERT INTO package_intents (user_id, plan_code, opened_at) VALUES (?, ?, ?) ON CONFLICT(user_id, plan_code) DO UPDATE SET opened_at = excluded.opened_at").run(userId, code, iso());

// ------------------------------------------------ the queue

const RANK = { receipt: 0, welcome: 0, listing: 1, package: 2, nearby: 3, campaign: 4, weekly: 5 };
const LIFE = { receipt: 2 * DAY, welcome: 2 * DAY, listing: 2 * DAY, package: 2 * DAY, nearby: DAY, weekly: 10 * HOUR, campaign: 30 * DAY };
// One message per kind, person and reason, ever.
export const queue = (kind, phone, ref, template, params, url = "", campaign = null) => indian(phone)
  ? db.prepare("INSERT OR IGNORE INTO wa_outbox (kind, rank, phone, ref, template, params, url, campaign_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(kind, RANK[kind], phone, ref, template, JSON.stringify(params), url, campaign, iso(), iso(Date.now() + LIFE[kind])).changes : 0;

export function welcomeWhatsApp(user) {
  if (getConfig("wa_auto").welcome && user?.phone && optedIn(user.phone)) queue("welcome", user.phone, "account", "hg_welcome", [first(user.name)]);
}

// Checkout offers WhatsApp only when a receipt can really go: a free open chat, or paid receipts.
const receiptPaid = () => {
  const cfg = getConfig("wa_auto");
  return (cfg.mode === "paid" || cfg.receiptPaid) && health().ready && templates().hg_receipt?.status === "APPROVED";
};
export const canSendReceipt = (phone) => receiptsReady() && getConfig("wa_auto").receipt && (receiptPaid() || (waReady() && chatOpen(phone)));
// The buyer asked for it at checkout. STOP still wins.
export function receiptWhatsApp({ orderId, phone, name, plan, amount, number }) {
  if (!getConfig("wa_auto").receipt || db.prepare("SELECT 1 FROM wa_optin WHERE phone = ? AND opted_out_at IS NOT NULL").get(phone)) return;
  queue("receipt", phone, orderId, "hg_receipt", [first(name), line(plan, 60), amount, number], orderId);
}

// Members who agreed. on: how they join to the table before.
const AGREED = "JOIN wa_optin o ON o.phone = u.phone AND o.opted_out_at IS NULL";
const people = (on) => `users u ON ${on} ${AGREED}`;
const OK_USER = "u.deleted_at IS NULL AND u.status = 'active'";
const LIVE = "p.region = 'India' AND p.status = 'Active' AND p.paused = 0 AND p.deleted_at IS NULL";
const DRAFT = "p.region = 'India' AND p.moderation_status = 'draft' AND p.approved_at IS NULL AND p.deleted_at IS NULL";
const placeOf = (p) => [p.locality, p.city].filter(Boolean).join(", ");
const priceOf = (p) => (p.price ? `${inr(p.price)}${p.purpose === "rent" ? " per month" : ""}` : "Owner se poochiye");

export function queueListings(now) {
  const rows = db.prepare(`SELECT p.*, u.phone, u.name AS person FROM properties p JOIN ${people("u.id = COALESCE(p.owner_user_id, p.created_by)")}
    WHERE ${DRAFT} AND ${OK_USER} AND p.updated_at < ? AND p.updated_at > ?`).all(sqlTime(now - 2 * HOUR), sqlTime(now - 3 * DAY));
  for (const p of rows) queue("listing", p.phone, p.id, "hg_listing_draft", [first(p.person), line([p.bhk ? `${p.bhk} BHK` : "", p.type, placeOf(p)].filter(Boolean).join(", ") || "Aapki property")], p.id);
}
export function queuePackages(now) {
  const rows = db.prepare(`SELECT i.*, l.name AS plan, u.phone, u.name FROM package_intents i JOIN plans l ON l.code = i.plan_code JOIN ${people("u.id = i.user_id")}
    WHERE ${OK_USER} AND i.opened_at < ? AND i.opened_at > ? AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status IN ('pending','active'))`).all(iso(now - HOUR), iso(now - 3 * DAY));
  for (const r of rows) queue("package", r.phone, `${r.plan_code}:${r.opened_at.slice(0, 7)}`, "hg_package", [first(r.name), line(r.plan, 60)]);
}
// Sent once when a listing goes live (lib/recommend.js decides if and what).
export function queueLiveOffer(user, p, offer) {
  if (getConfig("wa_auto").package && optedIn(user.phone)) queue("package", user.phone, `live:${p.id}`, "hg_listing_live", [first(user.name), line([p.title, placeOf(p)].filter(Boolean).join(", ")), line(offer, 80)], p.id);
}
export function queueNearby(now) {
  const viewers = db.prepare(`SELECT u.id, u.phone, u.name, MAX(v.last_at) AS last_at, v.property_id FROM user_views v JOIN ${people("u.id = v.user_id")} WHERE ${OK_USER} GROUP BY u.id
    HAVING MAX(v.last_at) < ? AND MAX(v.last_at) > ?`).all(iso(now - 3 * HOUR), iso(now - 2 * DAY));
  for (const u of viewers) {
    if (db.prepare("SELECT 1 FROM wa_outbox WHERE phone = ? AND kind = 'nearby' AND created_at > ?").get(u.phone, iso(now - 3 * DAY))) continue;
    const seen = db.prepare("SELECT * FROM properties WHERE id = ?").get(u.property_id);
    if (!seen?.city) continue;
    const p = db.prepare(`SELECT p.* FROM properties p WHERE ${LIVE} AND p.city = @city COLLATE NOCASE AND p.purpose = @purpose AND p.category = @category AND p.id <> @id
      AND COALESCE(p.owner_user_id, '') <> @me AND COALESCE(p.created_by, '') <> @me
      AND NOT EXISTS (SELECT 1 FROM user_views v WHERE v.user_id = @me AND v.property_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM wa_outbox w WHERE w.phone = @phone AND w.kind = 'nearby' AND w.ref = p.id)
      ORDER BY p.locality = @locality COLLATE NOCASE DESC, ABS(p.price - @price) LIMIT 1`).get({ city: seen.city, purpose: seen.purpose, category: seen.category, id: seen.id, me: u.id, phone: u.phone, locality: seen.locality || "", price: seen.price || 0 });
    if (p) queue("nearby", u.phone, p.id, "hg_nearby", [first(u.name), line(placeOf(seen), 60), line(p.title), priceOf(p)], p.slug);
  }
}

// Tuesday and Saturday 11 AM; Thursday 6 PM too when three a week are chosen.
const SLOTS = [[2, 11], [6, 11], [4, 18]];
export function queueWeekly(now) {
  const t = ist(now);
  if (!SLOTS.slice(0, getConfig("wa_auto").perWeek).some(([d, h]) => t.getUTCDay() === d && t.getUTCHours() === h)) return;
  const ref = t.toISOString().slice(0, 10);
  const all = Object.entries(TEMPLATES()).filter(([name, x]) => x.weekly && (freeMode() || templates()[name]?.status === "APPROVED"));
  for (const u of db.prepare(`SELECT u.id, u.phone, u.name FROM users u ${AGREED} WHERE ${OK_USER}`).all()) {
    // Someone who opened none of the last eight is left alone: it costs money and hurts the number's rating.
    const last = db.prepare("SELECT status FROM wa_outbox WHERE phone = ? AND kind = 'weekly' AND status IN ('delivered','read') ORDER BY id DESC LIMIT 8").all(u.phone);
    if (last.length === 8 && last.every((x) => x.status === "delivered")) continue;
    const roles = db.prepare("SELECT role FROM user_roles WHERE user_id = ?").all(u.id).map((r) => r.role);
    const fits = all.filter(([, x]) => x.who === "all" || (x.who === "buyer" ? roles.some((r) => ["buyer", "tenant"].includes(r)) : roles.some((r) => !["buyer", "tenant"].includes(r))));
    const used = (name) => db.prepare("SELECT MAX(created_at) m FROM wa_outbox WHERE phone = ? AND template = ?").get(u.phone, name).m || "";
    const pick = fits.map(([name]) => [used(name), name]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0];
    if (pick) queue("weekly", u.phone, ref, pick[1], [first(u.name)]);
  }
}

// ------------------------------------------------ sending

// Still true? A listing finished in the meantime needs no reminder.
function stillFits(m) {
  if (m.kind === "listing") return db.prepare(`SELECT 1 FROM properties p WHERE p.id = ? AND ${DRAFT}`).get(m.ref);
  if (m.kind === "nearby") return db.prepare(`SELECT 1 FROM properties p WHERE p.id = ? AND ${LIVE}`).get(m.ref);
  if (m.template === "hg_listing_live" && !db.prepare(`SELECT 1 FROM properties p WHERE p.id = ? AND ${LIVE}`).get(m.url)) return false;
  if (m.kind === "package") return !db.prepare("SELECT 1 FROM subscriptions s JOIN users u ON u.id = s.user_id WHERE u.phone = ? AND s.status IN ('pending','active')").get(m.phone);
  return true;
}
const SENT = "('sending','sent','delivered','read')";
const sentSince = (at) => db.prepare(`SELECT COUNT(*) n FROM wa_outbox WHERE status IN ${SENT} AND sent_at >= ?`).get(at).n;
// Months in India time.
const monthStart = (now) => iso(Date.parse(`${ist(now).toISOString().slice(0, 7)}-01T00:00:00Z`) - 5.5 * HOUR);
export const paidUse = (now = Date.now()) => ({ day: sentSince(iso(now - DAY)), month: sentSince(monthStart(now)) });

// Free mode: the same words as an ordinary reply. The rest of the month's free
// replies are kept for people who ask the bot something.
export const freeUse = () => ({ used: waSent(), limit: waLimits().limit, ours: Math.floor(waLimits().limit * 0.6) });
const fill = (s, values) => s.replace(/\{\{(\d+)\}\}/g, (_, n) => values[n - 1] ?? "");
async function sendFree(m) {
  const t = TEMPLATES()[m.template];
  const body = t?.body || templates()[m.template]?.body;
  const url = t?.url?.[1] || templates()[m.template]?.url || "";
  const id = body && (await sendLink(m.phone, fill(body, JSON.parse(m.params)), t?.url?.[0] || "Dekhiye", fill(url, [encodeURIComponent(m.url)]), FOOTER));
  return id ? { id: String(id) } : { error: "Could not be sent" };
}
// Not in the middle of a talk with the bot or an upload.
const quiet = (phone, kind, now) => {
  const c = db.prepare("SELECT step, last_in_at FROM wa_contacts WHERE phone = ?").get(phone);
  return !c.step && (kind === "welcome" || now - Date.parse(c.last_in_at) > 10 * 60_000);
};

// Receipts go at any hour and outside the "one message a day" rule. In an open chat the
// PDF itself goes, free. Otherwise the approved template, which Meta charges for: only when
// staff allowed that, and inside the same limits.
export async function sendReceipts(now = Date.now(), batch = 20) {
  const cfg = getConfig("wa_auto");
  if (!cfg.receipt) return;
  const paid = receiptPaid();
  const rows = db.prepare("SELECT * FROM wa_outbox WHERE kind = 'receipt' AND status = 'queued' AND expires_at > ? ORDER BY id").all(iso(now));
  const done = db.prepare("UPDATE wa_outbox SET status = CASE WHEN status = 'sending' THEN ? ELSE status END, error = ?, wamid = ? WHERE id = ?");
  let n = 0;
  for (const m of rows) {
    if (n >= batch) break;
    const open = waReady() && chatOpen(m.phone, now);
    const use = paidUse(now);
    if (open ? waSent() >= waLimits().hard : !paid || use.day >= cfg.dailyMax || use.month >= cfg.monthlyMax) continue;
    const inv = db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(m.ref);
    if (!inv) continue;
    const pdf = open && (await invoicePdf(inv));
    // Marked first: after a crash it is never sent twice.
    if (!db.prepare("UPDATE wa_outbox SET status = 'sending', sent_at = ? WHERE id = ? AND status = 'queued'").run(iso(now), m.id).changes) continue;
    n++;
    const params = JSON.parse(m.params);
    let r;
    if (open) {
      const id = await sendPdf(m.phone, pdf, invoiceFile(inv), fill(TEMPLATES().hg_receipt.body, params).replace("Apni receipt neeche ke button se download kijiye.", "Receipt is message ke saath hai."));
      r = id ? { id: String(id) } : { error: "Could not be sent" };
    } else r = await sendTemplate(m.phone, m.template, params, m.url);
    if (r.id) done.run("sent", "", r.id, m.id);
    else if (r.code === PAYMENT || SLOW_DOWN.includes(r.code)) {
      db.prepare("UPDATE wa_outbox SET status = 'queued', sent_at = NULL, error = ? WHERE id = ?").run(r.error, m.id);
      break;
    } else done.run("failed", r.error, "", m.id);
  }
}

const PAYMENT = 131042;
const SLOW_DOWN = [4, 80007, 130429, 131048, 131056, 133016];
export async function sendDue(now = Date.now(), batch = 20) {
  db.prepare("UPDATE wa_outbox SET status = 'expired', error = 'Could not be sent in time' WHERE status = 'queued' AND expires_at < ?").run(iso(now));
  const cfg = getConfig("wa_auto");
  const free = freeMode();
  if (!free && !health().ready) return 0;
  const hour = ist(now).getUTCHours();
  const awake = hour >= 9 && hour < 20;
  const known = templates();
  let sent = 0;
  const waiting = db.prepare("SELECT * FROM wa_outbox WHERE status = 'queued' AND kind <> 'receipt' ORDER BY rank, id").iterate();
  const rows = [];
  // The welcome may go at any hour: the person signed up a minute ago.
  for (const m of waiting) {
    if (rows.length >= batch) break;
    if ((!awake && m.kind !== "welcome") || (free ? !chatOpen(m.phone, now) || !quiet(m.phone, m.kind, now) : known[m.template]?.status !== "APPROVED") || (m.kind in cfg && !cfg[m.kind])) continue;
    if (db.prepare("SELECT 1 FROM wa_contacts WHERE phone = ? AND human_until > ?").get(m.phone, iso(now))) continue; // the owner is chatting
    if (m.kind !== "welcome") {
      const mine = (since) => db.prepare(`SELECT COUNT(*) n FROM wa_outbox WHERE phone = ? AND kind NOT IN ('welcome','receipt') AND status IN ${SENT} AND sent_at > ?`).get(m.phone, iso(now - since)).n;
      if (mine(20 * HOUR) >= 1 || mine(7 * DAY) >= 4 || rows.some((r) => r.phone === m.phone)) continue;
    }
    rows.push(m);
  }
  const done = db.prepare("UPDATE wa_outbox SET status = ?, error = ?, wamid = ? WHERE id = ?");
  for (const m of rows) {
    const use = paidUse(now);
    if (free ? waSent() >= freeUse().ours : use.day >= cfg.dailyMax || use.month >= cfg.monthlyMax) break;
    if (!optedIn(m.phone) || !stillFits(m)) {
      done.run("cancelled", "No longer needed", "", m.id);
      continue;
    }
    // Marked first: after a crash it is never sent twice.
    if (!db.prepare("UPDATE wa_outbox SET status = 'sending', sent_at = ? WHERE id = ? AND status = 'queued'").run(iso(now), m.id).changes) continue;
    const r = free ? await sendFree(m) : await sendTemplate(m.phone, m.template, JSON.parse(m.params), m.url);
    if (r.id) {
      // The delivery report can arrive before this line.
      db.prepare("UPDATE wa_outbox SET status = CASE status WHEN 'sending' THEN 'sent' ELSE status END, wamid = ? WHERE id = ?").run(r.id, m.id);
      sent++;
    } else if (r.code === PAYMENT || SLOW_DOWN.includes(r.code)) {
      db.prepare("UPDATE wa_outbox SET status = 'queued', sent_at = NULL, error = ? WHERE id = ?").run(r.error, m.id);
      if (r.code === PAYMENT) store("wa_health", { ...health(), ready: false, problems: [{ code: r.code, text: r.error, blocks: true }] });
      break;
    } else done.run("failed", r.error, "", m.id);
  }
  return sent;
}

// Delivery reports from the webhook.
const ORDER = { sending: 0, sent: 1, delivered: 2, read: 3 };
export function onStatus(s) {
  const m = s?.id && db.prepare("SELECT * FROM wa_outbox WHERE wamid = ?").get(String(s.id));
  if (!m) return;
  if (s.status === "failed") {
    const e = s.errors?.[0] || {};
    if (Number(e.code) === 131050) optOut(m.phone); // stopped our messages inside WhatsApp
    db.prepare("UPDATE wa_outbox SET status = 'failed', error = ? WHERE id = ?").run(cleanString(`${e.title || "Not delivered"} (${e.code || "?"})`, 200), m.id);
  } else if (ORDER[s.status] > (ORDER[m.status] ?? 9)) db.prepare("UPDATE wa_outbox SET status = ? WHERE id = ?").run(s.status, m.id);
}

let busy = false;
let synced = 0;
// Every minute.
export async function runWhatsApp(now = Date.now()) {
  if (busy || !receiptsReady()) return;
  busy = true;
  try {
    if (now - synced > 30 * 60_000) {
      synced = now;
      await syncMeta().catch((e) => console.error("WhatsApp status check failed:", e.message));
    }
    await sendReceipts(now);
    if (!waReady()) return;
    const cfg = getConfig("wa_auto");
    if (cfg.listing) queueListings(now);
    if (cfg.package) queuePackages(now);
    if (cfg.nearby) queueNearby(now);
    if (cfg.weekly) queueWeekly(now);
    await sendDue(now);
  } catch (e) {
    console.error("WhatsApp messages failed:", e.message);
  } finally {
    busy = false;
  }
}

// ------------------------------------------------ sent by hand (free)

// Staff open each chat in their own WhatsApp and press send there.
const byHand = (phone) => db.prepare("SELECT MAX(sent_at) at FROM wa_outbox WHERE phone = ? AND kind = 'manual'").get(phone).at;
export function openedByHand({ phone, name, note }) {
  if (!optedIn(phone)) optIn(phone, { name, source: "import", note });
  db.prepare("INSERT INTO wa_outbox (kind, rank, phone, ref, template, params, status, created_at, expires_at, sent_at) VALUES ('manual', 9, ?, ?, 'by_hand', '[]', 'opened', ?, ?, ?)").run(phone, nanoid(), iso(), iso(), iso());
}

// ------------------------------------------------ campaigns from the admin panel

export const MAX_ROWS = 5000;
export function readContacts(rows) {
  const good = new Map();
  const bad = [];
  let repeated = 0;
  let stopped = 0;
  rows.slice(0, MAX_ROWS).forEach((r, i) => {
    const phone = normalizePhone(cleanString(r?.phone, 30).replace(/\.0$/, ""));
    if (!indian(phone)) return void bad.push({ row: r?.row || i + 1, phone: cleanString(r?.phone, 30) });
    if (good.has(phone)) return void repeated++;
    if (db.prepare("SELECT 1 FROM wa_optin WHERE phone = ? AND opted_out_at IS NOT NULL").get(phone)) return void stopped++;
    good.set(phone, cleanString(r?.name, 80));
  });
  return { good: [...good].map(([phone, name]) => ({ phone, name, openedAt: byHand(phone) || "" })), bad, repeated, stopped };
}
export function startCampaign({ name, template, rows, note, by }) {
  const { good, ...skipped } = readContacts(rows);
  if (!good.length) return { error: "No usable number in this file.", ...skipped };
  const id = nanoid();
  const params = (n) => (vars(templates()[template].body) ? [first(n)] : []);
  db.transaction(() => {
    db.prepare("INSERT INTO wa_campaigns (id, name, template, consent_note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, name, template, note, by, iso());
    for (const c of good) {
      if (!optedIn(c.phone)) optIn(c.phone, { name: c.name, source: "import", note });
      queue("campaign", c.phone, id, template, params(c.name), "", id);
    }
  })();
  return { id, queued: good.length, ...skipped };
}
