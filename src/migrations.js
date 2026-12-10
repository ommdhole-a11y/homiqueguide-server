// Numbered schema migrations. Each runs once, inside a transaction, and is
// recorded in schema_migrations. Never edit a migration that has shipped:
// add a new one instead.

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function addColumn(db, table, column, definition) {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export const MIGRATIONS = [
  {
    id: "001_accounts_and_security",
    up(db) {
      // users: staff keep role 'admin'; public accounts get role 'member'.
      addColumn(db, "users", "phone", "TEXT");
      addColumn(db, "users", "email_verified", "INTEGER NOT NULL DEFAULT 0");
      addColumn(db, "users", "phone_verified", "INTEGER NOT NULL DEFAULT 0");
      addColumn(db, "users", "status", "TEXT NOT NULL DEFAULT 'active'");
      addColumn(db, "users", "failed_logins", "INTEGER NOT NULL DEFAULT 0");
      addColumn(db, "users", "locked_until", "TEXT");
      addColumn(db, "users", "last_login_at", "TEXT");
      addColumn(db, "users", "updated_at", "TEXT");
      addColumn(db, "users", "deleted_at", "TEXT");

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users (phone) WHERE phone IS NOT NULL;

        CREATE TABLE IF NOT EXISTS user_roles (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, role)
        );

        CREATE TABLE IF NOT EXISTS user_profiles (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          avatar_url TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          company_name TEXT NOT NULL DEFAULT '',
          company_website TEXT NOT NULL DEFAULT '',
          rera_number TEXT NOT NULL DEFAULT '',
          gst_number TEXT NOT NULL DEFAULT '',
          about TEXT NOT NULL DEFAULT '',
          terms_accepted_at TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS user_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          remember INTEGER NOT NULL DEFAULT 0,
          user_agent TEXT NOT NULL DEFAULT '',
          ip TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
          expires_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions (user_id, revoked_at);

        CREATE TABLE IF NOT EXISTS otp_codes (
          id TEXT PRIMARY KEY,
          purpose TEXT NOT NULL,
          target TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT NOT NULL,
          consumed_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_otp_target ON otp_codes (target, purpose, created_at);

        CREATE TABLE IF NOT EXISTS password_resets (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS oauth_accounts (
          provider TEXT NOT NULL,
          provider_user_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          email TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (provider, provider_user_id)
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_id TEXT,
          action TEXT NOT NULL,
          entity TEXT NOT NULL DEFAULT '',
          entity_id TEXT NOT NULL DEFAULT '',
          meta TEXT NOT NULL DEFAULT '{}',
          ip TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs (entity, entity_id);
        CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs (actor_id, created_at);
      `);
    },
  },
];

export function runMigrations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const done = new Set(db.prepare("SELECT id FROM schema_migrations").all().map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    db.transaction(() => {
      m.up(db);
      db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run(m.id);
    })();
    console.log(`Migration applied: ${m.id}`);
  }
}
