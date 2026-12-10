// Phase 5: in-app notification centre and email preferences.
import { Router } from "express";
import db from "../../db.js";
import { NOTIFICATION_KINDS } from "../../lib/notify.js";
import { emailConfigured } from "../../services/email.js";

const router = Router();

router.get("/notifications", (req, res) => {
  const unread = req.query.unread === "1";
  const rows = db
    .prepare(
      `SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE user_id = ? ${unread ? "AND read_at IS NULL" : ""}
       ORDER BY created_at DESC, id DESC LIMIT 100`
    )
    .all(req.account.id);
  const count = db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(req.account.id).n;
  res.json({ data: rows.map((r) => ({ ...r, read: Boolean(r.read_at) })), unread: count });
});

router.get("/notifications/count", (req, res) => {
  res.json({ data: db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(req.account.id).n });
});

router.post("/notifications/read", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 200) : null;
  if (ids?.length) {
    const st = db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE id = ? AND user_id = ? AND read_at IS NULL");
    db.transaction(() => ids.forEach((id) => st.run(id, req.account.id)))();
  } else {
    db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL").run(req.account.id);
  }
  res.json({ success: true });
});

router.get("/notifications/preferences", (req, res) => {
  const saved = Object.fromEntries(
    db.prepare("SELECT kind, email FROM notification_preferences WHERE user_id = ?").all(req.account.id).map((r) => [r.kind, Boolean(r.email)])
  );
  res.json({
    data: {
      emailAvailable: emailConfigured(),
      kinds: Object.entries(NOTIFICATION_KINDS).map(([kind, label]) => ({ kind, label, email: saved[kind] ?? true })),
    },
  });
});

router.put("/notifications/preferences", (req, res) => {
  const prefs = req.body?.preferences || {};
  const st = db.prepare(
    "INSERT INTO notification_preferences (user_id, kind, email) VALUES (?, ?, ?) ON CONFLICT (user_id, kind) DO UPDATE SET email = excluded.email"
  );
  db.transaction(() => {
    for (const kind of Object.keys(NOTIFICATION_KINDS)) if (kind in prefs) st.run(req.account.id, kind, prefs[kind] ? 1 : 0);
  })();
  res.json({ success: true });
});

export default router;
