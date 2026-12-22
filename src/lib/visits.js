// Visit slots: the owner opens times, a buyer books one, both get a calendar
// invite. One slot can only ever be booked once.
import crypto from "crypto";
import { nanoid } from "nanoid";
import db from "../db.js";
import { createListingLead, addActivity } from "./leads.js";
import { notify } from "./notify.js";
import { sendEmail, emailConfigured } from "../services/email.js";

export const openSlots = (propertyId) =>
  db.prepare("SELECT id, starts_at AS startsAt FROM visit_slots WHERE property_id = ? AND visit_id IS NULL AND starts_at > ? ORDER BY starts_at LIMIT 60").all(propertyId, new Date(Date.now() + 30 * 60_000).toISOString());

const stamp = (iso) => iso.replace(/[-:]/g, "").replace(/\.\d+/, "");
const icsText = (s) => String(s).replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, "\\n");
export function ics({ id, startsAt, title, place, link, cancelled = false }) {
  const end = new Date(Date.parse(startsAt) + 30 * 60_000).toISOString();
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HomiqueGuide//Visits//EN", `METHOD:${cancelled ? "CANCEL" : "PUBLISH"}`, "BEGIN:VEVENT", `UID:${id}@homiqueguide.com`, `SEQUENCE:${cancelled ? 1 : 0}`, `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(startsAt)}`, `DTEND:${stamp(end)}`, `SUMMARY:${icsText(`Property visit: ${title}`)}`, `LOCATION:${icsText(link || place)}`, `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`,
    "BEGIN:VALARM", "TRIGGER:-PT2H", "ACTION:DISPLAY", "DESCRIPTION:Property visit in 2 hours", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}
export const istTime = (iso) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

// Returns { visit } or { error }.
export function bookSlot({ property, slotId, buyer, mode }) {
  const id = nanoid();
  const link = mode === "video" ? `https://meet.jit.si/HomiqueGuide-${crypto.randomBytes(9).toString("hex")}` : "";
  const out = db.transaction(() => {
    const slot = db.prepare("SELECT * FROM visit_slots WHERE id = ? AND property_id = ? AND starts_at > ?").get(slotId, property.id, new Date().toISOString());
    if (!slot) return { error: "This time is no longer available. Choose another one." };
    if (!db.prepare("UPDATE visit_slots SET visit_id = ? WHERE id = ? AND visit_id IS NULL").run(id, slotId).changes) return { error: "Someone just booked this time. Choose another one." };
    const { lead } = createListingLead({ property, name: buyer.name, email: buyer.email, phone: buyer.phone || "", message: `Booked a ${mode === "video" ? "video" : "site"} visit for ${istTime(slot.starts_at)}.`, source: "visit_booking", buyerUserId: buyer.id, region: property.region, interest: property.purpose === "rent" ? "renting" : "buying" });
    db.prepare("INSERT INTO site_visits (id, lead_id, property_id, scheduled_at, assigned_to, created_by, mode, video_link, buyer_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, lead.id, property.id, slot.starts_at, lead.assigned_to || property.owner_user_id || property.created_by, buyer.id, mode, link, buyer.id);
    if (["new", "contacted", "qualified"].includes(lead.stage)) db.prepare("UPDATE leads SET stage = 'visit_scheduled', status = 'Qualified' WHERE id = ?").run(lead.id);
    addActivity(lead.id, buyer.id, "visit", `Visit booked for ${istTime(slot.starts_at)}`, { visitId: id, at: slot.starts_at });
    return { visit: { id, startsAt: slot.starts_at, mode, link, assignee: lead.assigned_to || property.owner_user_id || property.created_by } };
  })();
  if (out.error) return out;
  const { visit } = out;
  notify(visit.assignee, "visit_scheduled", `${buyer.name} booked a visit`, `${property.title}, ${istTime(visit.startsAt)}`, "/visits");
  invite(property, visit, [buyer.email, db.prepare("SELECT email FROM users WHERE id = ?").get(visit.assignee)?.email]);
  return out;
}

export function invite(property, visit, emails, cancelled = false) {
  if (!emailConfigured()) return;
  const place = [property.locality, property.city].filter(Boolean).join(", ");
  const text = `${cancelled ? "This visit was cancelled" : "Your visit is booked"}.\n\n${property.title}\n${istTime(visit.startsAt)} (India time)\n${visit.link ? `Video link: ${visit.link}` : `Place: ${place}. Ask the lister for the exact address.`}\n\nDo not pay any token or advance before you see the property.`;
  for (const to of new Set(emails.filter(Boolean))) {
    sendEmail({
      to, subject: `${cancelled ? "Visit cancelled" : "Visit booked"}: ${property.title}`, text, html: `<p>${text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]).replace(/\n/g, "<br>")}</p>`,
      attachments: [{ filename: "visit.ics", content: ics({ id: visit.id, startsAt: visit.startsAt, title: property.title, place, link: visit.link, cancelled }), contentType: "text/calendar" }],
    }).catch((e) => console.error("Visit email failed:", e.message));
  }
}

// The buyer cancels: the slot opens again.
export function cancelVisit(visitId, buyerId) {
  const v = db.prepare("SELECT * FROM site_visits WHERE id = ? AND buyer_user_id = ? AND status = 'scheduled'").get(visitId, buyerId);
  if (!v) return false;
  db.transaction(() => {
    db.prepare("UPDATE site_visits SET status = 'cancelled', outcome = 'Cancelled by the visitor', updated_at = datetime('now') WHERE id = ?").run(v.id);
    db.prepare("UPDATE visit_slots SET visit_id = NULL WHERE visit_id = ?").run(v.id);
  })();
  const p = db.prepare("SELECT * FROM properties WHERE id = ?").get(v.property_id);
  notify(v.assigned_to, "visit_scheduled", "A visit was cancelled", `${p?.title || ""}, ${istTime(v.scheduled_at)}`, "/visits");
  if (p) invite(p, { id: v.id, startsAt: v.scheduled_at, link: v.video_link }, [db.prepare("SELECT email FROM users WHERE id = ?").get(v.assigned_to)?.email], true);
  return true;
}
