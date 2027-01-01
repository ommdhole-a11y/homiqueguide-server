// Deleting in the admin panel can be undone for 90 days (Deleted items page).
// Leads and listings are only hidden, because other records point to them. The
// rest leaves its table and its row is kept here.

import db from "../db.js";

export const KEEP_DAYS = 90;
const KINDS = {
  leads: { label: "Lead", title: () => "", hide: true },
  properties: { label: "Listing", title: (r) => r.title, hide: true },
  faqs: { label: "FAQ", title: (r) => r.question },
  seo_pages: { label: "SEO page", title: (r) => `${r.page_type}: ${r.slug_pattern}` },
  banners: { label: "Banner", title: (r) => r.title || r.placement || "Banner" },
  blog_posts: { label: "Blog post", title: (r) => r.title },
  news_posts: { label: "News story", title: (r) => r.title },
};

// Returns false when there is no such row.
export function moveToTrash(kind, id, userId) {
  const k = KINDS[kind];
  const row = db.prepare(`SELECT * FROM ${kind} WHERE id = ?${k.hide ? " AND deleted_at IS NULL" : ""}`).get(id);
  if (!row) return false;
  db.transaction(() => {
    db.prepare("INSERT INTO deleted_items (kind, item_id, title, region, row, deleted_by) VALUES (?, ?, ?, ?, ?, ?)").run(
      kind, row.id, String(k.title(row) || "").slice(0, 200), row.region || "", k.hide ? "" : JSON.stringify(row), userId || null
    );
    if (kind === "properties") db.prepare("UPDATE properties SET deleted_at = datetime('now'), status = 'Draft', updated_at = datetime('now') WHERE id = ?").run(id);
    else if (k.hide) db.prepare(`UPDATE ${kind} SET deleted_at = datetime('now') WHERE id = ?`).run(id);
    else db.prepare(`DELETE FROM ${kind} WHERE id = ?`).run(id);
  })();
  return true;
}

export function listTrash({ limit, offset }) {
  const total = db.prepare("SELECT COUNT(*) n FROM deleted_items").get().n;
  const rows = db
    .prepare(`SELECT d.id, d.kind, COALESCE(NULLIF(d.title, ''), (SELECT name FROM leads WHERE id = d.item_id), '') AS title, d.region, d.deleted_at, u.name AS deleted_by FROM deleted_items d
      LEFT JOIN users u ON u.id = d.deleted_by ORDER BY d.id DESC LIMIT ? OFFSET ?`)
    .all(limit, offset);
  return { total, rows: rows.map((r) => ({ id: r.id, kind: r.kind, label: KINDS[r.kind]?.label || r.kind, title: r.title, region: r.region, deletedAt: r.deleted_at, deletedBy: r.deleted_by || "" })) };
}

// Brings one back. Returns { item } or { error, status }.
export function restoreFromTrash(trashId) {
  const t = db.prepare("SELECT * FROM deleted_items WHERE id = ?").get(trashId);
  if (!t || !KINDS[t.kind]) return { status: 404, error: "This item is not here any more." };
  if (t.kind === "properties" && db.prepare("SELECT 1 FROM properties p JOIN users u ON u.id = p.owner_user_id WHERE p.id = ? AND u.deleted_at IS NOT NULL").get(t.item_id)) {
    return { status: 409, error: "The owner has deleted their account, so this listing cannot come back." };
  }
  try {
    db.transaction(() => {
      if (KINDS[t.kind].hide) {
        // A listing comes back as a draft: staff look at it before it is live again.
        const back = t.kind === "properties" ? "deleted_at = NULL, status = 'Draft', moderation_status = 'draft', updated_at = datetime('now')" : "deleted_at = NULL";
        if (!db.prepare(`UPDATE ${t.kind} SET ${back} WHERE id = ?`).run(t.item_id).changes) throw new Error("gone");
      } else {
        const row = JSON.parse(t.row);
        const cols = db.prepare(`PRAGMA table_info(${t.kind})`).all().map((c) => c.name).filter((c) => c in row);
        db.prepare(`INSERT INTO ${t.kind} (${cols.join(", ")}) VALUES (${cols.map((c) => `@${c}`).join(", ")})`).run(row);
      }
      db.prepare("DELETE FROM deleted_items WHERE id = ?").run(t.id);
    })();
  } catch (e) {
    if (e.message === "gone") return { status: 404, error: "This item is not here any more." };
    if (/UNIQUE/.test(e.message)) return { status: 409, error: "A newer item uses the same address. Delete or rename that one first." };
    throw e;
  }
  return { item: { kind: t.kind, id: t.item_id, title: t.title } };
}

// Nightly: what is older than 90 days goes for good. Hidden listings stay, as
// they always have, because old leads show them.
export function emptyTrash() {
  const old = "deleted_at < datetime('now', ?)";
  const since = `-${KEEP_DAYS} days`;
  db.transaction(() => {
    db.prepare(`DELETE FROM leads WHERE deleted_at IS NOT NULL AND id IN (SELECT item_id FROM deleted_items WHERE kind = 'leads' AND ${old})`).run(since);
    db.prepare(`DELETE FROM deleted_items WHERE ${old}`).run(since);
  })();
}

// Pictures of deleted banners and articles are still needed if they come back.
export function trashUrls() {
  const out = [];
  for (const { row } of db.prepare("SELECT row FROM deleted_items WHERE row <> ''").all()) {
    for (const m of row.matchAll(/(?:\/uploads\/|https:\/\/)[^\s"'\\)]+\.(?:webp|jpg|png|avif|pdf)/g)) out.push(m[0]);
  }
  return out;
}
