import "dotenv/config";
import db from "./db.js";
import { seed } from "./seed.js";
import { createApp } from "./app.js";
import { optimizeUploads } from "./optimizeUploads.js";
import { runReminders } from "./lib/notify.js";
import { tick as runJobs } from "./lib/jobs.js";

if (process.env.NODE_ENV === "production" && (process.env.JWT_SECRET || "").length < 32) {
  console.error("JWT_SECRET must be at least 32 characters in production.");
  process.exit(1);
}

const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
if (userCount === 0) {
  seed();
}

const port = Number(process.env.PORT) || 4000;
createApp().listen(port, () => {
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
});
