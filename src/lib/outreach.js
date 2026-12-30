// The mail schedule: writes once to builders and brokers about free listings.
//
// The mailbox may send 100 mails in 24 hours, and login codes use it too, so
// the schedule keeps to its own daily number, stops when the mailbox is nearly
// full, and spreads the mails over the day. A company is never written to
// twice. Answers, "No" and returned mails are read from the company mailbox.
import db from "../db.js";
import { emailConfigured, sendEmail } from "../services/email.js";
import { emailAddressProblem } from "./emailAddress.js";
import { cleanString, normalizeEmail } from "./validate.js";
import { addressExists } from "./addressExists.js";
import { isProduction } from "./security.js";
import { CITIES } from "./geo.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
export const MAILBOX_MAX = 100; // what the mail plan allows in 24 hours
const KEEP_FREE = 25; // kept for codes, passwords and alerts
export const PER_DAY_MAX = MAILBOX_MAX - KEEP_FREE;
const KEY = "outreach";

export const DEFAULTS = {
  on: false, perDay: 60, fromHour: 9, toHour: 19, paused: [], order: ["Maharashtra", "Madhya Pradesh", "Chhattisgarh", "Delhi", "Uttar Pradesh", "Gujarat", "Bihar", "Odisha", "West Bengal", "Kerala", "Tamil Nadu", "Karnataka"], problem: "", mailCursor: "",
  subject: "Send us your {city} {things}, we will list them free",
  body: `Dear {company} team,

HomiqueGuide (https://homiqueguide.com) is an Indian property website where people look for flats, houses, plots, commercial spaces and new projects to buy or rent.

We would like to add your {city} {things}. There is no listing fee and no brokerage.

You can add them yourself here: https://homiqueguide.com/post-property

Or just reply with the {thing} name, location, price, home sizes, RERA number and photos, and we will list it for you. We will send you the page to check first, and publish it only after you confirm.

Which {thing} should we start with?

Regards,
Team HomiqueGuide
contact@homiqueguide.com`,
};
// Always added, so nobody can remove the way out by editing the text.
export const FOOTER = `We found this address on your company website. If you do not wish to hear from us, reply "No" and we will not write again.`;

export const settings = () => ({ ...DEFAULTS, ...JSON.parse(db.prepare("SELECT value FROM app_config WHERE key = ?").get(KEY)?.value || "{}") });
export function saveSettings(change) {
  const next = { ...settings(), ...change };
  db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(KEY, JSON.stringify(next));
  return next;
}

// ------------------------------------------------ the mail

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function compose(c, s = settings()) {
  const builder = c.kind !== "broker";
  const words = { company: c.company, city: c.city, thing: builder ? "project" : "property", things: builder ? "projects" : "properties" };
  const fill = (t) => t.replace(/\{(company|city|things?)\}/g, (_, k) => words[k]);
  const text = `${fill(s.body).trim()}\n\n${FOOTER}`;
  const link = (h) => h.replace(/https:\/\/[^\s)<]+/g, (u) => `<a href="${u.replace(/"/g, "%22")}">${u.replace("https://", "")}</a>`);
  // Plain on purpose: a designed mail lands in Gmail's Promotions tab.
  const html = `<div dir="ltr">${text.split(/\n{2,}/).map((p) => `<p>${link(esc(p)).replace(/\n/g, "<br>")}</p>`).join("\n")}</div>`;
  return { subject: fill(s.subject).replace(/\s+/g, " ").trim(), text, html };
}

// ------------------------------------------------ the list

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rediffmail|hotmail|outlook|live|icloud|aol|protonmail|zoho)\./;
const domainOf = (email) => String(email).toLowerCase().split("@")[1] || "";
const ownDomain = (email) => { const d = domainOf(email); return d && !FREE_MAIL.test(d) ? d : ""; };
const ROW = "SELECT * FROM outreach_contacts";

// The state may be left out when the city is one we know.
const cityState = new Map(CITIES.flatMap((c) => [c.name, c.slug, ...c.alt].map((n) => [n.toLowerCase(), c.state])));

export function addContacts(rows) {
  const out = { added: 0, already: 0, wrong: [] };
  const add = db.prepare("INSERT OR IGNORE INTO outreach_contacts (company, email, kind, city, state, website, found_on, status, note, sent_at) VALUES (@company, @email, @kind, @city, @state, @website, @found, @status, @note, @sentAt)");
  db.transaction(() => rows.forEach((r, i) => {
    const company = cleanString(r?.company, 120), city = cleanString(r?.city, 60), email = normalizeEmail(r?.email);
    const state = cleanString(r?.state, 60) || cityState.get(city.toLowerCase()) || "";
    const why = !company ? "No company name" : !email || emailAddressProblem(email) ? "Wrong email" : !city ? "No city" : !state ? "State not known, add it" : "";
    if (why) return out.wrong.push({ row: i + 1, company, email: cleanString(r?.email, 120), why });
    // Someone at this company already said no.
    const no = ownDomain(email) && db.prepare("SELECT 1 FROM outreach_contacts WHERE status = 'stopped' AND email LIKE ?").get(`%@${ownDomain(email)}`);
    const sent = r.sentAt && !isNaN(new Date(r.sentAt)) ? new Date(r.sentAt).toISOString() : null;
    const done = add.run({ company, email, city, state, kind: /build|develop/i.test(r.kind || "builder") ? "builder" : "broker", website: cleanString(r.website, 200), found: cleanString(r.foundOn, 300), status: no ? "stopped" : sent ? "sent" : "queued", note: no ? "Someone at this company said no" : "", sentAt: sent });
    if (done.changes) out.added++; else out.already++;
  }))();
  return out;
}

// ------------------------------------------------ answers and returned mails

const SAYS_NO = /^\s*(no\b(?!\s*(problem|issue|worries|brokerage|charge|fee))|not interested|stop\b|unsubscribe|remove (me|us|my|our)|do not (mail|email|contact|write)|don'?t (mail|email|contact|write)|please (stop|remove|unsubscribe|do not|don'?t))/i;
const firstWords = (t) => String(t || "").split(/\n\s*(?:>|On .{5,200}wrote:|-{2,} ?Original|From:)/)[0].trim();

export function readAnswers() {
  const s = settings();
  const mails = db.prepare("SELECT rowid, from_email, subject, body_text FROM mail_messages WHERE direction = 'in' AND rowid > ? ORDER BY rowid LIMIT 500").all(Number(s.mailCursor) || 0);
  if (!mails.length) return;
  const mark = db.prepare("UPDATE outreach_contacts SET status = ?, note = ? WHERE id = ?");
  db.transaction(() => {
    for (const m of mails) {
      const from = m.from_email.toLowerCase();
      if (/^(mailer-daemon|postmaster|mail-daemon|bounce)/.test(from)) {
        if (/delay/i.test(m.subject)) continue; // still being tried
        // Two kinds arrive: "<name@firm.in>: host said…" and "addressed to name@firm.in."
        const named = [...m.body_text.matchAll(/<([^<>\s@]+@[^<>\s]+)>(?=:)|(?:addressed to|Final-Recipient: ?rfc822;) *<?([^<>\s;]+@[^<>\s;]+?)>?\.?(?=\s|$)/gi)].map((x) => (x[1] || x[2]).toLowerCase());
        for (const e of new Set(named)) {
          const c = db.prepare(`${ROW} WHERE email = ? AND status = 'sent'`).get(e);
          if (c) mark.run("bounced", "The mail came back: this address does not take mail", c.id);
        }
        continue;
      }
      if (/^(auto|automatic reply|out of office)/i.test(m.subject)) continue;
      const d = ownDomain(from);
      const c = db.prepare(`${ROW} WHERE email = ?`).get(from) || (d && db.prepare(`${ROW} WHERE email LIKE ? AND sent_at IS NOT NULL ORDER BY sent_at DESC`).get(`%@${d}`));
      if (!c) continue;
      const no = SAYS_NO.test(firstWords(m.body_text)) || /^(re:\s*)?(no|stop|unsubscribe)\W*$/i.test(m.subject);
      if (no) {
        mark.run("stopped", `Said no (${from})`, c.id);
        if (d) db.prepare("UPDATE outreach_contacts SET status = 'stopped', note = 'Someone at this company said no' WHERE email LIKE ? AND status = 'queued'").run(`%@${d}`);
      } else if (c.sent_at && c.status !== "stopped") mark.run("replied", `Answered from ${from}`, c.id);
    }
    saveSettings({ mailCursor: mails.at(-1).rowid });
  })();
}

// ------------------------------------------------ sending

const ist = (ms) => new Date(ms + 5.5 * HOUR);
const sqlTime = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);
const sentSince = (ms) => db.prepare("SELECT COUNT(*) n FROM outreach_contacts WHERE sent_at > ?").get(new Date(ms).toISOString()).n;
// Everything the mailbox sent, our mails included. Mails sent by the first
// script are only in our own list, so the larger number counts.
export const mailboxUse = (now = Date.now()) => Math.max(sentSince(now - DAY), db.prepare("SELECT COUNT(*) n FROM mail_log WHERE status IN ('sent','failed') AND created_at > ?").get(sqlTime(now - DAY)).n);
export const gapMs = (s) => Math.max(60_000, Math.floor(((s.toHour - s.fromHour) * HOUR) / s.perDay));

function nextContact(s) {
  const waiting = db.prepare("SELECT DISTINCT state FROM outreach_contacts WHERE status = 'queued'").all().map((x) => x.state).filter((x) => !s.paused.includes(x));
  const place = (x) => (s.order.includes(x) ? s.order.indexOf(x) : 999);
  const state = waiting.sort((a, b) => place(a) - place(b) || a.localeCompare(b))[0];
  return state ? db.prepare(`${ROW} WHERE status = 'queued' AND state = ? ORDER BY id LIMIT 1`).get(state) : null;
}

// Why nothing goes out right now, in words for the panel. "" means it is sending.
export function waitingFor(now = Date.now(), s = settings()) {
  if (!s.on) return s.problem || "The schedule is off.";
  if (!emailConfigured()) return "The mailbox is not set up on this server.";
  if (!nextContact(s)) return "Every company in the list has been written to.";
  const h = ist(now).getUTCHours();
  if (h < s.fromHour || h >= s.toHour) return `Outside the hours. It goes on at ${s.fromHour}:00.`;
  if (sentSince(now - DAY) >= s.perDay) return `Today's ${s.perDay} mails are sent. It goes on by itself.`;
  if (mailboxUse(now) >= MAILBOX_MAX - 10) return "The mailbox is close to its daily limit. The rest is kept for login codes.";
  return "";
}

let busy = false;
export async function runOutreach(now = Date.now(), exists = isProduction() ? addressExists : async () => true) {
  if (busy) return null;
  busy = true;
  try {
    readAnswers();
    // Left over from a restart in the middle of a mail: it may have gone, so it is not sent again.
    db.prepare("UPDATE outreach_contacts SET status = 'failed', note = 'The server restarted while sending. Not sent again.' WHERE status = 'sending' AND sent_at < ?").run(new Date(now - 10 * 60_000).toISOString());
    const s = settings();
    if (waitingFor(now, s)) return null;
    // Many returned mails harm the address that also sends login codes.
    const last = db.prepare("SELECT status FROM outreach_contacts WHERE sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 40").all();
    const back = last.filter((x) => x.status === "bounced").length;
    if (back < 6 && s.bouncesSeen) saveSettings({ bouncesSeen: 0 });
    if (back >= 6 && back > (s.bouncesSeen || 0)) { // more than when it was last switched on again
      saveSettings({ on: false, bouncesSeen: back, problem: `Stopped by itself: ${back} of the last ${last.length} mails came back. Check the list, then switch it on again.` });
      return null;
    }
    const latest = db.prepare("SELECT MAX(sent_at) t FROM outreach_contacts").get().t;
    if (latest && now - Date.parse(latest) < gapMs(s)) return null;
    const c = nextContact(s);
    const at = new Date(now).toISOString();
    const set = (status, note, sentAt) => db.prepare("UPDATE outreach_contacts SET status = ?, note = ?, sent_at = ? WHERE id = ?").run(status, note, sentAt, c.id);
    // Websites often show closed addresses. Asking first keeps mails from coming back.
    if (emailConfigured() && !(await exists(c.email))) {
      set("failed", "Closed address: the company's mail server does not know it. No mail was sent.", null);
      return { id: c.id, ok: false };
    }
    set("sending", "", at); // written first, so a crash can never mail anyone twice
    try {
      const ok = await sendEmail({ to: c.email, ...compose(c, s), from: "HomiqueGuide <contact@homiqueguide.com>", logAs: "Free listing mail" });
      if (ok) set("sent", "", at); else set("failed", "This address cannot receive mail", null);
      if (s.failures) saveSettings({ failures: 0 });
      return { id: c.id, ok };
    } catch (e) {
      const failures = (s.failures || 0) + 1;
      const theirs = e.responseCode >= 500 && e.code === "EENVELOPE"; // this address was refused
      // Refused by our own mail server or not reached: it did not go, so it keeps its place.
      const notSent = !theirs && (e.responseCode >= 400 || ["EAUTH", "ECONNECTION", "EDNS", "ESOCKET"].includes(e.code));
      set(notSent ? "queued" : "failed", notSent ? "" : String(e.message).slice(0, 200), notSent ? null : at);
      saveSettings(failures >= 3 || /limit|quota|spam|blocked|suspend/i.test(e.message) || e.code === "EAUTH"
        ? { on: false, failures: 0, problem: `Stopped by itself: the mail server said "${String(e.message).slice(0, 160)}".` }
        : { failures });
      return { id: c.id, ok: false };
    }
  } finally {
    busy = false;
  }
}
