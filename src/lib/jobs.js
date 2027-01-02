// Scheduled work, run inside the API process (it is already on 24x7, so no n8n
// server is needed). Each job runs once per period even across restarts.
import fs from "fs";
import path from "path";
import db, { dataDir } from "../db.js";
import { rebuildStats } from "./fairPrice.js";
import { refreshListing, checkBroker } from "./trust/index.js";
import { hashOldPhotos } from "./trust/phash.js";
import { runAlerts, scoreLeads, weeklyReports, staleListings } from "./alerts.js";
import { refreshAmenities, refreshSummaries } from "./locality.js";
import { embedListings } from "./search.js";
import { runPackages } from "./plans.js";
import { reconcile } from "./commerce.js";
import { cleanFlows } from "./waBot.js";
import { runIndexNow } from "./indexNow.js";
import { emptyTrash } from "./trash.js";
import { clearOldLeads } from "./oldLeads.js";

export function rebuildAll() {
  rebuildStats();
  for (const p of db.prepare("SELECT id FROM properties WHERE deleted_at IS NULL AND region = 'India'").all()) refreshListing(p.id);
}

// One dated copy a day, seven kept. Safe while the site is running.
export async function backup() {
  const dir = path.join(dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true });
  await db.backup(path.join(dir, `homiqueguide-${new Date().toISOString().slice(0, 10)}.db`));
  const mine = fs.readdirSync(dir).filter((f) => /^homiqueguide-\d{4}-\d\d-\d\d\.db$/.test(f)).sort();
  for (const f of mine.slice(0, -7)) fs.rmSync(path.join(dir, f));
}

const JOBS = {
  hourly: [["alerts", runAlerts], ["payments", reconcile], ["packages", runPackages], ["search engines", runIndexNow]],
  nightly: [
    ["backup", backup], ["photo hashes", () => hashOldPhotos()], ["prices and trust", rebuildAll],
    ["brokers", () => db.prepare("SELECT DISTINCT owner_user_id AS id FROM properties WHERE owner_user_id IS NOT NULL").all().forEach((u) => checkBroker(u.id))],
    ["lead scores", scoreLeads], ["stale listings", staleListings], ["embeddings", () => embedListings(200)], ["localities", () => refreshAmenities()], ["summaries", () => refreshSummaries()],
    ["whatsapp chats", cleanFlows],
    ["deleted items", emptyTrash],
    ["old enquiries", clearOldLeads],
    ["cleanup", () => db.exec("DELETE FROM ai_cache WHERE created_at < datetime('now','-30 days'); DELETE FROM mail_log WHERE created_at < datetime('now','-90 days'); DELETE FROM usage_limits WHERE day < date('now','-7 days'); DELETE FROM wa_messages WHERE created_at < datetime('now','-7 days'); DELETE FROM visit_slots WHERE visit_id IS NULL AND starts_at < datetime('now','-1 day'); DELETE FROM user_views WHERE last_at < date('now','-30 days'); DELETE FROM package_intents WHERE opened_at < date('now','-30 days');")],
  ],
  weekly: [["owner reports", weeklyReports]],
};

// Period names in India time: nightly from 2 AM, weekly from Monday 9 AM.
export function due(now = new Date()) {
  const t = new Date(now.getTime() + 5.5 * 3600_000);
  const day = t.toISOString().slice(0, 10);
  const out = { hourly: t.toISOString().slice(0, 13) };
  if (t.getUTCHours() >= 2) out.nightly = day;
  if (t.getUTCDay() === 1 && t.getUTCHours() >= 9) out.weekly = day;
  return out;
}

let busy = false;
export async function tick(now) {
  if (busy) return;
  busy = true;
  try {
    for (const [kind, period] of Object.entries(due(now))) {
      const key = `job:${kind}`;
      if (db.prepare("SELECT value FROM app_config WHERE key = ?").get(key)?.value === period) continue;
      db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, period);
      for (const [name, job] of JOBS[kind]) {
        try {
          await job();
        } catch (e) {
          console.error(`Job "${name}" failed:`, e.message);
        }
      }
    }
  } finally {
    busy = false;
  }
}
