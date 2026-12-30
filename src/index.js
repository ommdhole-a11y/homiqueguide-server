import "dotenv/config";
import db from "./db.js";
import { mailboxReady, syncMail } from "./lib/mailbox.js";
import { seed } from "./seed.js";
import { createApp } from "./app.js";
import { optimizeUploads } from "./optimizeUploads.js";
import { runReminders } from "./lib/notify.js";
import { tick as runJobs } from "./lib/jobs.js";
import { runWhatsApp } from "./lib/waCampaign.js";
import { remindUploads } from "./lib/waBot.js";
import { runOutreach } from "./lib/outreach.js";

if (process.env.NODE_ENV === "production" && (process.env.JWT_SECRET || "").length < 32) {
  console.error("JWT_SECRET must be at least 32 characters in production.");
  process.exit(1);
}

const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
if (userCount === 0) {
  seed();
}

const port = Number(process.env.PORT) || 4000;
const server = createApp().listen(port, () => {
  console.log(`HomiqueGuide API running on http://localhost:${port}`);
  const sweep = () => optimizeUploads().catch((e) => console.error("Upload optimisation failed:", e.message));
  sweep();
  setInterval(sweep, 24 * 60 * 60_000).unref();
  // Follow-up and site-visit reminders (Phase 5).
  const tick = () => {
    try {
      runReminders();
    } catch (e) {
      console.error("Reminders failed:", e.message);
    }
  };
  setInterval(tick, 5 * 60_000).unref();
  tick();
  // Alerts, prices, trust scores, reports, backups (lib/jobs.js).
  setInterval(runJobs, 5 * 60_000).unref();
  setTimeout(runJobs, 20_000).unref();
  // New mail for support@, sales@ and the others (lib/mailbox.js).
  if (mailboxReady()) {
    setInterval(syncMail, 2 * 60_000).unref();
    setTimeout(syncMail, 10_000).unref();
  }
  // The mail schedule: one company at a time (lib/outreach.js).
  setInterval(() => runOutreach().catch((e) => console.error("Mail schedule failed:", e.message)), 60_000).unref();
  // Messages we start on WhatsApp (lib/waCampaign.js).
  setInterval(() => {
    runWhatsApp();
    remindUploads().catch((e) => console.error("WhatsApp reminder failed:", e.message));
  }, 60_000).unref();
});

// A request has two minutes to arrive in full (photo uploads on slow phones).
server.requestTimeout = 120_000;

// On a restart, finish the requests already running, then close the database.
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  const end = () => {
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  };
  server.close(end);
  server.closeIdleConnections();
  setTimeout(end, 1200).unref(); // PM2 kills the process after 1.6 s
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
