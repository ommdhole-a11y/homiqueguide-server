// The privacy policies of the UK, US and India sites say enquiries are kept for
// up to 24 months, unless a matter is still open. So 24 months after the last
// thing that happened to an enquiry it is deleted for good, with its notes,
// visits and follow-ups. One that a deal, a booking or a paid package points to
// stays for the accounts, without the person's details.
import db from "../db.js";
import { audit } from "./security.js";

export const KEEP_MONTHS = 24;
const NO_NAME = "Details removed";

// A later date in any of these keeps the enquiry (a visit or follow-up can be in the future).
const SINCE = [
  ["lead_activities", "created_at"], ["site_visits", "scheduled_at"], ["site_visits", "updated_at"],
  ["follow_ups", "due_at"], ["follow_ups", "done_at"], ["follow_ups", "created_at"],
  ["deals", "created_at"], ["bookings", "created_at"], ["lead_allocations", "created_at"], ["lead_allocations", "settled_at"],
].map(([table, col]) => `AND NOT EXISTS (SELECT 1 FROM ${table} x WHERE x.lead_id = l.id AND datetime(x.${col}) >= @since)`).join("\n    ");
const ACCOUNTS = ["deals", "bookings", "lead_allocations"].map((t) => `EXISTS (SELECT 1 FROM ${t} x WHERE x.lead_id = l.id)`).join(" OR ");

export function clearOldLeads() {
  const { since } = db.prepare("SELECT datetime('now', ?) AS since").get(`-${KEEP_MONTHS} months`);
  const done = { deleted: 0, cleared: 0 };
  db.transaction(() => {
    const old = db.prepare(`SELECT l.id, (${ACCOUNTS}) AS accounts FROM leads l
    WHERE datetime(l.created_at) < @since AND COALESCE(datetime(l.updated_at), '') < @since AND l.name <> '${NO_NAME}'
    ${SINCE}`).all({ since });
    for (const { id, accounts } of old) {
      // The bell messages repeat the person's name.
      db.prepare("DELETE FROM notifications WHERE link = ?").run(`/leads/${id}`);
      if (accounts) {
        db.prepare(`UPDATE leads SET name = '${NO_NAME}', email = '', phone = '', message = '', budget = '', score_reason = '', buyer_user_id = NULL WHERE id = ?`).run(id);
        db.prepare("UPDATE lead_activities SET body = '' WHERE lead_id = ?").run(id);
        db.prepare("UPDATE site_visits SET notes = '', outcome = '', video_link = '', buyer_user_id = NULL WHERE lead_id = ?").run(id);
        db.prepare("UPDATE follow_ups SET note = '' WHERE lead_id = ?").run(id);
        done.cleared += 1;
      } else {
        db.prepare("DELETE FROM leads WHERE id = ?").run(id); // notes, visits and follow-ups go with it
        db.prepare("DELETE FROM deleted_items WHERE kind = 'leads' AND item_id = ?").run(id);
        done.deleted += 1;
      }
    }
  })();
  if (done.deleted || done.cleared) audit(null, "leads.old_cleared", { entity: "lead", meta: done });
  return done;
}
