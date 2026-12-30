// Mail schedule: companies we write to once about free listings (lib/outreach.js).
export const OUTREACH_MIGRATIONS = [
  {
    id: "025_mail_schedule",
    up(db) {
      db.exec(`
        CREATE TABLE outreach_contacts (
          id INTEGER PRIMARY KEY, company TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, kind TEXT NOT NULL DEFAULT 'builder' CHECK (kind IN ('builder','broker')),
          city TEXT NOT NULL, state TEXT NOT NULL, website TEXT NOT NULL DEFAULT '', found_on TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','replied','stopped','bounced','failed')),
          note TEXT NOT NULL DEFAULT '', sent_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_outreach_queue ON outreach_contacts (status, state, id);
        CREATE INDEX idx_outreach_sent ON outreach_contacts (sent_at);
      `);
    },
  },
];
