// In-app notifications, plus an email copy when SMTP is configured and the
// user has not turned that kind off.

import db from "../db.js";
import { emailConfigured, emailIsDevMode, sendEmail } from "../services/email.js";

export const NOTIFICATION_KINDS = {
  lead_new: "New enquiry",
  lead_assigned: "Lead assigned to you",
  visit_scheduled: "Site visit scheduled",
  visit_reminder: "Site visit reminder",
  followup_due: "Follow-up due",
  property_moderation: "Listing review result",
  team: "Team updates",
  booking: "Bookings",
  partner: "Channel partner updates",
  verification: "Verification result",
  message: "New chat message",
  alert: "Saved search alerts",
  package: "Packages",
  weekly_report: "Weekly listing report",
};

const insert = db.prepare("INSERT INTO notifications (user_id, kind, title, body, link) VALUES (?, ?, ?, ?, ?)");
const dashboardUrl = () => (process.env.DASHBOARD_URL || "http://localhost:5174").replace(/\/$/, "");

export function wantsEmail(userId, kind) {
  const row = db.prepare("SELECT email FROM notification_preferences WHERE user_id = ? AND kind = ?").get(userId, kind);
  return row ? Boolean(row.email) : true;
}

export function notify(userId, kind, title, body = "", link = "") {
  if (!userId) return;
  insert.run(userId, kind, String(title).slice(0, 200), String(body).slice(0, 1000), link);
  if (!(emailConfigured() || emailIsDevMode()) || !wantsEmail(userId, kind)) return;
  const user = db.prepare("SELECT name, email FROM users WHERE id = ? AND deleted_at IS NULL").get(userId);
  if (!user?.email) return;
  const url = link ? `${dashboardUrl()}${link}` : dashboardUrl();
  sendEmail({
    to: user.email,
    subject: `${title} | HomiqueGuide`,
    text: `Hi ${user.name},\n\n${title}\n${body}\n\nOpen: ${url}\n\nYou can change these emails in Notifications > Preferences.`,
    html: `<p>Hi ${escapeHtml(user.name)},</p><p><strong>${escapeHtml(title)}</strong><br>${escapeHtml(body)}</p><p><a href="${url}">Open in HomiqueGuide</a></p><p style="color:#888;font-size:12px">Change these emails in Notifications &gt; Preferences.</p>`,
  }).catch((e) => console.error("Notification email failed:", e.message));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Runs every few minutes: follow-ups that came due and visits starting within
// two hours get one notification each.
export function runReminders() {
  const due = db
    .prepare(
      `SELECT f.id, f.assigned_to, f.note, l.name, l.id AS lead_id FROM follow_ups f JOIN leads l ON l.id = f.lead_id
       WHERE f.done_at IS NULL AND f.notified_at IS NULL AND f.due_at <= ? AND l.deleted_at IS NULL`
    )
    .all(new Date().toISOString());
  for (const f of due) {
    notify(f.assigned_to, "followup_due", `Follow up with ${f.name}`, f.note, `/leads/${f.lead_id}`);
    db.prepare("UPDATE follow_ups SET notified_at = datetime('now') WHERE id = ?").run(f.id);
  }
  const soon = db
    .prepare(
      `SELECT v.id, v.assigned_to, v.scheduled_at, l.name, l.id AS lead_id FROM site_visits v JOIN leads l ON l.id = v.lead_id
       WHERE v.status = 'scheduled' AND v.reminded_at IS NULL AND v.scheduled_at <= ? AND v.scheduled_at >= ?`
    )
    .all(new Date(Date.now() + 2 * 3600_000).toISOString(), new Date().toISOString());
  for (const v of soon) {
    notify(v.assigned_to, "visit_reminder", `Site visit with ${v.name} soon`, new Date(v.scheduled_at).toUTCString(), `/visits`);
    db.prepare("UPDATE site_visits SET reminded_at = datetime('now') WHERE id = ?").run(v.id);
  }
}
