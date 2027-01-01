// Safety of files and deletions.
export const SAFETY_MIGRATIONS = [
  {
    // Who uploaded each file kept on the server (lib/privateFiles.js).
    id: "026_private_uploads",
    up(db) {
      db.exec(`
        CREATE TABLE private_uploads (url TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE INDEX idx_property_media_url ON property_media (url);
        CREATE INDEX idx_verification_document ON verification_requests (document_url);
      `);
    },
  },
  {
    // What staff deleted, kept for 90 days so it can be brought back (lib/trash.js).
    id: "027_deleted_items",
    up(db) {
      db.exec(`
        CREATE TABLE deleted_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL,
          region TEXT NOT NULL DEFAULT '', row TEXT NOT NULL, deleted_by TEXT, deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_deleted_items_time ON deleted_items (deleted_at);
      `);
    },
  },
];
