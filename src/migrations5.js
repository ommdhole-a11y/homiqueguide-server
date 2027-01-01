// Who uploaded each file kept on the server (lib/privateFiles.js).
export const SAFETY_MIGRATIONS = [
  {
    id: "026_private_uploads",
    up(db) {
      db.exec(`
        CREATE TABLE private_uploads (url TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE INDEX idx_property_media_url ON property_media (url);
        CREATE INDEX idx_verification_document ON verification_requests (document_url);
      `);
    },
  },
];
