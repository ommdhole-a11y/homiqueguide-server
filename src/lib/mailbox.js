// The company mailbox inside the admin panel. support@, sales@ and the others
// are aliases of one mailbox, so one login (SMTP_USER / SMTP_PASS) reads them
// all; each mail is filed under the address it was sent to. Reading never
// changes or deletes anything in the real mailbox.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import sanitizeHtml from "sanitize-html";
import { nanoid } from "nanoid";
import db from "../db.js";
import { sendEmail } from "../services/email.js";

export const DOMAIN = "homiqueguide.com";
export const BOXES = [
  { key: "contact", label: "Contact", about: "Everything sent to contact@, and privacy requests" },
  { key: "support", label: "Support", about: "Problems with an account, login or listing" },
  { key: "help", label: "Help", about: "How-to questions from buyers and owners" },
  { key: "content", label: "Content", about: "Blog, news, corrections and guest articles" },
  { key: "sales", label: "Sales", about: "Packages, advertising and builder pages" },
  { key: "billing", label: "Billing", about: "Payments, receipts and refunds" },
];
export const BOX_KEYS = BOXES.map((b) => b.key);
export const addressOf = (box) => `${box}@${DOMAIN}`;

const MAX_BYTES = 25 * 1024 * 1024;
const clip = (v, n) => String(v ?? "").slice(0, n);

// ------------------------------------------------ reading

const env = (k) => (process.env[k] || "").trim();
const imapHost = () => env("IMAP_HOST") || (env("SMTP_HOST").startsWith("smtp.") ? env("SMTP_HOST").replace("smtp.", "imap.") : "");
export const mailboxReady = () => Boolean(imapHost() && env("SMTP_USER") && env("SMTP_PASS")) && env("MAIL_SYNC") !== "off";

let connect = () => new ImapFlow({ host: imapHost(), port: Number(env("IMAP_PORT")) || 993, secure: true, auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS") }, logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000 });
export const useMailClient = (fn) => (connect = fn); // tests

async function withInbox(fn) {
  const c = connect();
  c.on?.("error", () => {}); // a dropped line is reported by the call that was waiting
  await c.connect();
  try {
    const lock = await c.getMailboxLock("INBOX", { readOnly: true });
    try { return await fn(c); } finally { lock.release(); }
  } finally {
    await c.logout().catch(() => c.close?.());
  }
}

const list = (a) => [].concat(a || []).flatMap((x) => x.value || []).flatMap((x) => x.group || [x]).filter((x) => x.address);
export function boxFor(mail) {
  const raw = ["delivered-to", "x-original-to", "envelope-to"].flatMap((h) => [].concat(mail.headers.get(h) || [])).map((x) => (typeof x === "string" ? x : x?.text || ""));
  const all = [...raw, ...list(mail.to).map((x) => x.address), ...list(mail.cc).map((x) => x.address)].join(" ").toLowerCase();
  return BOX_KEYS.filter((k) => k !== "contact").find((k) => new RegExp(`(^|[^a-z0-9._+-])${k}@${DOMAIN.replace(".", "\\.")}(?![a-z0-9.-])`).test(all)) || "contact";
}

// Only plain formatting is kept: no scripts, forms, styles from the head or
// pictures loaded from elsewhere (they tell the sender the mail was opened).
export function cleanHtml(html) {
  let hidden = 0;
  const out = sanitizeHtml(String(html || ""), {
    allowedTags: ["p", "br", "div", "span", "b", "strong", "i", "em", "u", "s", "a", "ul", "ol", "li", "blockquote", "pre", "code", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "center", "font", "small", "sub", "sup"],
    allowedAttributes: { a: ["href"], td: ["align", "colspan", "rowspan"], th: ["align", "colspan", "rowspan"], "*": ["style"] },
    allowedStyles: { "*": { color: [/^[#a-z0-9(),.\s%]+$/i], "text-align": [/^\w+$/], "font-weight": [/^\w+$/], "font-style": [/^\w+$/], "font-size": [/^\d{1,2}(\.\d+)?(px|pt|em|rem)$/] } },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    transformTags: { img: () => { hidden++; return { tagName: "span", attribs: {} }; }, a: (tag, a) => ({ tagName: "a", attribs: { href: a.href || "" } }) },
  });
  return { html: clip(out, 500_000), hidden };
}

const seen = db.prepare("SELECT id FROM mail_messages WHERE message_id = ?");
const add = db.prepare(`INSERT INTO mail_messages (id, box, direction, thread, uid, uid_validity, message_id, from_name, from_email, to_text, subject, body_text, body_html, hidden_images, attachments, read_at, by_user, sent_as, created_at)
  VALUES (@id, @box, @direction, @thread, @uid, @uidValidity, @messageId, @fromName, @fromEmail, @to, @subject, @text, @html, @hidden, @attachments, @readAt, @by, @sentAs, @at)`);
const base = { uid: null, uidValidity: null, html: "", hidden: 0, attachments: "[]", readAt: null, by: null, sentAs: "" };
const threadOf = (refs) => {
  for (const r of refs) { const m = db.prepare("SELECT thread FROM mail_messages WHERE message_id = ?").get(r); if (m) return m.thread; }
  return null;
};

function save(mail, { uid, uidValidity, wasRead, at }) {
  const messageId = clip(mail.messageId || `<none-${uidValidity}-${uid}@${DOMAIN}>`, 500);
  if (seen.get(messageId)) return 0;
  const id = nanoid();
  const from = list(mail.from)[0] || { name: "", address: "" };
  const { html, hidden } = cleanHtml(mail.html || "");
  const refs = [mail.inReplyTo, ...[].concat(mail.references || [])].filter(Boolean).slice(0, 50);
  const when = new Date(at || mail.date || Date.now());
  add.run({ ...base, id, box: boxFor(mail), direction: "in", thread: threadOf(refs) || id, uid, uidValidity: String(uidValidity), messageId,
    fromName: clip(from.name, 200), fromEmail: clip(from.address, 254), to: clip([].concat(mail.to || []).map((x) => x.text).join(", "), 1000), subject: clip(mail.subject, 500),
    text: clip(mail.text, 200_000), html, hidden,
    attachments: JSON.stringify((mail.attachments || []).map((a) => ({ name: clip(a.filename || "file", 200), type: a.contentType, size: a.size, inline: Boolean(a.related) }))),
    readAt: wasRead ? new Date().toISOString() : null, at: (isNaN(when) ? new Date() : when).toISOString() });
  return 1;
}

const KEY = "mail_sync";
export const syncState = () => JSON.parse(db.prepare("SELECT value FROM app_config WHERE key = ?").get(KEY)?.value || "{}");
const keep = (s) => db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(KEY, JSON.stringify(s));

let running = null;
// Brings in what arrived since last time. Calls made meanwhile share one run.
export const syncMail = () => (running ||= run().finally(() => (running = null)));
async function run() {
  const old = syncState();
  try {
    const r = await withInbox(async (c) => {
      const uidValidity = String(c.mailbox.uidValidity);
      let last = old.uidValidity === uidValidity ? old.lastUid || 0 : 0;
      let added = 0;
      if (!c.mailbox.exists) return { uidValidity, last, added };
      const found = [];
      for await (const m of c.fetch(`${last + 1}:*`, { uid: true, flags: true, size: true, internalDate: true }, { uid: true })) if (m.uid > last) found.push(m);
      found.sort((a, b) => a.uid - b.uid);
      // 100 a run, so a full mailbox never holds up the site.
      for (const m of found.slice(0, 100)) {
        const part = await c.fetchOne(String(m.uid), m.size > MAX_BYTES ? { headers: true } : { source: true }, { uid: true });
        if (part) {
          try {
            added += save(await simpleParser(part.source || part.headers), { uid: m.uid, uidValidity, wasRead: m.flags?.has("\\Seen"), at: m.internalDate });
          } catch (e) { console.error(`Mail ${m.uid} could not be read:`, e.message); }
        }
        last = m.uid;
        keep({ ...old, uidValidity, lastUid: last });
      }
      return { uidValidity, last, added };
    });
    keep({ uidValidity: r.uidValidity, lastUid: r.last, at: new Date().toISOString(), error: "" });
    return { added: r.added };
  } catch (e) {
    const error = e.authenticationFailed ? "The mailbox did not accept the login." : "The mailbox did not answer.";
    keep({ ...syncState(), error, failedAt: new Date().toISOString() });
    console.error("Mail check failed:", e.message);
    return { added: 0, error };
  }
}

// Files stay in the mailbox and are fetched when somebody opens one.
export async function readAttachment(m, index) {
  return withInbox(async (c) => {
    if (String(c.mailbox.uidValidity) !== m.uid_validity) return null;
    const part = await c.fetchOne(String(m.uid), { source: true }, { uid: true });
    return part ? (await simpleParser(part.source)).attachments[index] || null : null;
  });
}

// ------------------------------------------------ sending

// Sends as the chosen address. If the mail server does not allow that, the
// mail goes out from the main address and answers go there too.
export async function sendFrom({ box, to, subject, text, reply, user }) {
  const label = BOXES.find((b) => b.key === box).label;
  const name = box === "contact" ? "HomiqueGuide" : `HomiqueGuide ${label}`;
  const messageId = `<${nanoid(24)}@${DOMAIN}>`;
  const refs = reply ? db.prepare("SELECT message_id FROM mail_messages WHERE thread = ? ORDER BY created_at DESC LIMIT 20").all(reply.thread).map((x) => x.message_id).reverse() : [];
  const mail = { to, subject, text, messageId, ...(reply ? { inReplyTo: reply.message_id, references: refs } : {}) };
  let sentAs = addressOf(box);
  let ok;
  try {
    ok = await sendEmail({ ...mail, from: `${name} <${sentAs}>` });
  } catch (e) {
    if (box === "contact" || ![550, 553].includes(e.responseCode) || !/sender|not owned/i.test(e.response || "")) throw e;
    sentAs = addressOf("contact");
    ok = await sendEmail({ ...mail, from: `${name} <${sentAs}>` });
  }
  if (!ok) return null;
  const id = nanoid();
  add.run({ ...base, id, box, direction: "out", thread: reply?.thread || id, messageId, fromName: user.name, fromEmail: sentAs, to, subject, text, readAt: new Date().toISOString(), by: user.id, sentAs, at: new Date().toISOString() });
  return { id, sentAs };
}

export const unreadIn = (boxes) => (boxes.length ? db.prepare(`SELECT COUNT(*) n FROM mail_messages WHERE direction = 'in' AND read_at IS NULL AND done_at IS NULL AND box IN (${boxes.map(() => "?").join(",")})`).get(...boxes).n : 0);
