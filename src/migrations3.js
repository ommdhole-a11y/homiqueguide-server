// Package sales: plans for four audiences, orders, payments, invoices, refunds,
// coupons, promotions, lead allowances, recommendations and channel partners.
// Same rules as migrations.js: never edit one that has shipped. Money is whole paise.
import { LEAD_RULES, REFUND_RULE, REFUND_RULE_LEADS } from "./seed/packageRules.js";
import { BUILDER_PACKAGES, PACKAGES } from "./seed/packages.js";

export const COMMERCE_MIGRATIONS = (addColumn) => [
  {
    id: "019_package_sales",
    up(db) {
      // SQLite cannot change a CHECK, so the three package tables are rebuilt
      // with their rows. `price` and `amount` stay readable in rupees.
      db.exec(`
        CREATE TABLE plans_new (
          code TEXT PRIMARY KEY, audience TEXT NOT NULL CHECK (audience IN ('owner','agent','developer','partner')),
          name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
          price_paise INTEGER CHECK (price_paise IS NULL OR price_paise >= 0),
          price REAL GENERATED ALWAYS AS (price_paise / 100.0) VIRTUAL,
          gst_rate REAL NOT NULL DEFAULT 18, gst_inclusive INTEGER NOT NULL DEFAULT 1,
          duration_days INTEGER NOT NULL DEFAULT 30, lead_min INTEGER, lead_max INTEGER,
          features TEXT NOT NULL DEFAULT '[]', entitlements TEXT NOT NULL DEFAULT '{}', refund_policy TEXT NOT NULL DEFAULT '',
          popular INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO plans_new (code, audience, name, description, price_paise, duration_days, features, entitlements, refund_policy, active, sort_order)
          SELECT code, audience, name, description, CAST(ROUND(price * 100) AS INTEGER), duration_days, features, entitlements, refund_policy, active, sort_order FROM plans;

        CREATE TABLE subscriptions_new (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, plan_code TEXT NOT NULL REFERENCES plans_new(code),
          order_id TEXT, property_id TEXT REFERENCES properties(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','waiting','active','rejected','expired','refund_due','refunded')),
          amount_paise INTEGER NOT NULL DEFAULT 0, amount REAL GENERATED ALWAYS AS (amount_paise / 100.0) VIRTUAL,
          days INTEGER, lead_min INTEGER, lead_max INTEGER,
          utr TEXT NOT NULL DEFAULT '', entitlements TEXT NOT NULL DEFAULT '{}',
          note TEXT NOT NULL DEFAULT '', starts_at TEXT, ends_at TEXT, reminded_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO subscriptions_new (id, user_id, plan_code, status, amount_paise, utr, entitlements, note, starts_at, ends_at, reminded_at, created_at)
          SELECT id, user_id, plan_code, status, CAST(ROUND(amount * 100) AS INTEGER), utr, entitlements, note, starts_at, ends_at, reminded_at, created_at FROM subscriptions;

        CREATE TABLE package_intents_new (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, plan_code TEXT NOT NULL REFERENCES plans_new(code) ON DELETE CASCADE,
          opened_at TEXT NOT NULL, PRIMARY KEY (user_id, plan_code)
        );
        INSERT INTO package_intents_new SELECT user_id, plan_code, opened_at FROM package_intents;

        DROP TABLE package_intents;
        DROP TABLE subscriptions;
        DROP TABLE plans;
        ALTER TABLE plans_new RENAME TO plans;
        ALTER TABLE subscriptions_new RENAME TO subscriptions;
        ALTER TABLE package_intents_new RENAME TO package_intents;
        CREATE UNIQUE INDEX idx_subscriptions_utr ON subscriptions (utr) WHERE utr <> '';
        CREATE INDEX idx_subscriptions_user ON subscriptions (user_id, status);
        CREATE UNIQUE INDEX idx_subscriptions_order ON subscriptions (order_id) WHERE order_id IS NOT NULL;

        CREATE TABLE coupons (
          code TEXT PRIMARY KEY COLLATE NOCASE, kind TEXT NOT NULL CHECK (kind IN ('percent','flat')), value INTEGER NOT NULL CHECK (value > 0),
          plan_codes TEXT NOT NULL DEFAULT '[]', max_uses INTEGER, per_user INTEGER NOT NULL DEFAULT 1,
          starts_at TEXT, ends_at TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE orders (
          id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
          plan_code TEXT NOT NULL REFERENCES plans(code), property_id TEXT REFERENCES properties(id) ON DELETE SET NULL,
          snapshot TEXT NOT NULL, billing TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
          list_paise INTEGER NOT NULL, discount_paise INTEGER NOT NULL DEFAULT 0, base_paise INTEGER NOT NULL, tax_paise INTEGER NOT NULL DEFAULT 0,
          total_paise INTEGER NOT NULL CHECK (total_paise >= 0), refunded_paise INTEGER NOT NULL DEFAULT 0,
          coupon_code TEXT, partner_id TEXT,
          provider TEXT NOT NULL, provider_order_id TEXT,
          status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','checking','paid','failed','expired','cancelled','partially_refunded','refunded')),
          problem TEXT NOT NULL DEFAULT '', paid_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX idx_orders_provider ON orders (provider, provider_order_id) WHERE provider_order_id IS NOT NULL;
        CREATE INDEX idx_orders_user ON orders (user_id, created_at);
        CREATE INDEX idx_orders_status ON orders (status, created_at);

        CREATE TABLE payments (
          id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), provider TEXT NOT NULL, provider_payment_id TEXT NOT NULL,
          method TEXT NOT NULL DEFAULT '', amount_paise INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'INR',
          status TEXT NOT NULL CHECK (status IN ('checking','captured','failed','rejected','duplicate','mismatch')),
          note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (provider, provider_payment_id)
        );
        CREATE INDEX idx_payments_order ON payments (order_id);
        CREATE TABLE payment_events (
          provider TEXT NOT NULL, event_id TEXT NOT NULL, type TEXT NOT NULL, order_id TEXT, result TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (provider, event_id)
        );
        CREATE TABLE refunds (
          id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), payment_id TEXT NOT NULL REFERENCES payments(id),
          amount_paise INTEGER NOT NULL CHECK (amount_paise > 0), reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed')), provider_refund_id TEXT,
          created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), done_at TEXT
        );
        CREATE INDEX idx_refunds_order ON refunds (order_id);

        CREATE TABLE counters (name TEXT PRIMARY KEY, n INTEGER NOT NULL);
        CREATE TABLE invoices (
          id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
          data TEXT NOT NULL, issued_at TEXT NOT NULL
        );
        CREATE TRIGGER invoices_no_update BEFORE UPDATE ON invoices BEGIN SELECT RAISE(ABORT, 'Invoices cannot be changed.'); END;
        CREATE TRIGGER invoices_no_delete BEFORE DELETE ON invoices BEGIN SELECT RAISE(ABORT, 'Invoices cannot be deleted.'); END;

        CREATE TABLE promotions (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE, subscription_id TEXT REFERENCES subscriptions(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK (type IN ('featured','priority','campaign','social','badge')),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','completed','expired','cancelled')),
          starts_at TEXT, ends_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_promotions_property ON promotions (property_id, status);
        CREATE INDEX idx_promotions_sub ON promotions (subscription_id);
        CREATE TABLE promotion_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, promotion_id TEXT NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
          actor_id TEXT, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE lead_allocations (
          lead_id TEXT PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
          subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'delivered' CHECK (status IN ('delivered','disputed','replaced')),
          reason TEXT NOT NULL DEFAULT '', delivered_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), settled_at TEXT
        );
        CREATE INDEX idx_lead_allocations_sub ON lead_allocations (subscription_id, status);

        CREATE TABLE package_recommendations (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          property_id TEXT REFERENCES properties(id) ON DELETE CASCADE, plan_code TEXT NOT NULL, answers TEXT NOT NULL DEFAULT '{}',
          result TEXT NOT NULL DEFAULT 'shown' CHECK (result IN ('shown','chosen','compared','dismissed')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX idx_recommendations_property ON package_recommendations (user_id, property_id) WHERE property_id IS NOT NULL;

        CREATE TABLE partner_applications (
          id TEXT PRIMARY KEY, user_id TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL,
          city TEXT NOT NULL, business_name TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', experience TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','under_review','approved','rejected','suspended')),
          note TEXT NOT NULL DEFAULT '', code TEXT UNIQUE, commission_pct REAL, reviewed_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE partner_commissions (
          id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES partner_applications(id), order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
          base_paise INTEGER NOT NULL, pct REAL NOT NULL, amount_paise INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','cancelled')),
          reference TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      addColumn(db, "leads", "partner_ref", "TEXT NOT NULL DEFAULT ''");
      // The broker's own page on the website (package benefit).
      addColumn(db, "user_profiles", "page_slug", "TEXT");
      addColumn(db, "user_profiles", "page_on", "INTEGER NOT NULL DEFAULT 0");
      db.exec("CREATE UNIQUE INDEX idx_profiles_page ON user_profiles (page_slug) WHERE page_slug IS NOT NULL");

      // The eight placeholder packages never had a price. Hidden, not deleted.
      db.prepare("UPDATE plans SET active = 0 WHERE price_paise IS NULL").run();
      const add = db.prepare(`INSERT OR IGNORE INTO plans (code, audience, name, description, price_paise, duration_days, lead_min, lead_max, features, entitlements, popular, active, sort_order)
        VALUES (@code, @audience, @name, @description, @price, @days, @leadMin, @leadMax, @features, @entitlements, @popular, @active, @sort)`);
      PACKAGES.forEach((p, i) => add.run({
        leadMin: null, leadMax: null, ...p, price: p.price == null ? null : p.price * 100, features: JSON.stringify(p.features),
        entitlements: JSON.stringify(p.entitlements || {}), popular: p.popular ? 1 : 0, active: p.active ? 1 : 0, sort: 100 + i,
      }));
    },
  },
  {
    // The business is not registered for GST, so no price may say it holds GST.
    // Anything staff already typed is kept.
    id: "020_package_rules",
    up(db) {
      const row = db.prepare("SELECT value FROM app_config WHERE key = 'commerce'").get();
      if (!row || !JSON.parse(row.value).gstin) db.prepare("UPDATE plans SET gst_rate = 0").run();
      db.prepare("UPDATE plans SET refund_policy = CASE WHEN lead_min > 0 THEN ? ELSE ? END WHERE price_paise > 0 AND refund_policy = ''").run(REFUND_RULE_LEADS, REFUND_RULE);
      db.prepare("INSERT OR IGNORE INTO app_config (key, value) VALUES ('lead_rules', ?)").run(JSON.stringify(LEAD_RULES));
    },
  },
  {
    // Three priced builder packages instead of four quote-only ones (hidden, not deleted).
    id: "021_builder_packages",
    up(db) {
      db.prepare("UPDATE plans SET active = 0 WHERE code IN ('dev_starter','dev_growth','dev_premium','dev_enterprise')").run();
      const add = db.prepare(`INSERT OR IGNORE INTO plans (code, audience, name, description, price_paise, duration_days, gst_rate, features, entitlements, refund_policy, popular, active, sort_order)
        VALUES (@code, 'developer', @name, @description, @price, @days, 0, @features, @entitlements, @refund, @popular, 1, @sort)`);
      BUILDER_PACKAGES.forEach((p, i) => add.run({ code: p.code, name: p.name, description: p.description, price: p.price * 100, days: p.days, features: JSON.stringify(p.features), entitlements: JSON.stringify(p.entitlements), refund: REFUND_RULE, popular: p.popular ? 1 : 0, sort: 130 + i }));
    },
  },
  {
    // Pages in a builder's own name, with their logo and number: /builders/<slug>.
    id: "022_builder_pages",
    up(db) {
      db.exec(`
        CREATE TABLE builders (
          id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, old_slugs TEXT NOT NULL DEFAULT '[]', name TEXT NOT NULL, match_names TEXT NOT NULL DEFAULT '[]',
          logo_url TEXT NOT NULL DEFAULT '', cover_url TEXT NOT NULL DEFAULT '', tagline TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '', whatsapp TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', hours TEXT NOT NULL DEFAULT '',
          since INTEGER, delivered TEXT NOT NULL DEFAULT '', rera_number TEXT NOT NULL DEFAULT '', highlights TEXT NOT NULL DEFAULT '[]',
          user_id TEXT REFERENCES users(id) ON DELETE SET NULL, active INTEGER NOT NULL DEFAULT 0, agreed_at TEXT, agreed_note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      addColumn(db, "leads", "builder_id", "TEXT");
      // Broker page addresses used before: printed QR cards keep working.
      addColumn(db, "user_profiles", "old_page_slugs", "TEXT NOT NULL DEFAULT '[]'");
      db.exec("CREATE INDEX idx_leads_builder ON leads (builder_id) WHERE builder_id IS NOT NULL");
    },
  },
  {
    // Company mail in the admin panel; the partner programme is gone. Its old
    // tables stay, so nothing already recorded is lost.
    id: "023_mail_and_no_partners",
    up(db) {
      db.exec(`
        CREATE TABLE mail_messages (
          id TEXT PRIMARY KEY, box TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('in','out')), thread TEXT NOT NULL,
          uid INTEGER, uid_validity TEXT, message_id TEXT NOT NULL UNIQUE, from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '', to_text TEXT NOT NULL DEFAULT '',
          subject TEXT NOT NULL DEFAULT '', body_text TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '', hidden_images INTEGER NOT NULL DEFAULT 0, attachments TEXT NOT NULL DEFAULT '[]',
          read_at TEXT, done_at TEXT, by_user TEXT REFERENCES users(id) ON DELETE SET NULL, sent_as TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
        );
        CREATE INDEX idx_mail_box ON mail_messages (box, direction, created_at);
        CREATE INDEX idx_mail_thread ON mail_messages (thread);
        CREATE TABLE mail_access (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, box TEXT NOT NULL, can_reply INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, box));
        CREATE TABLE mail_log (id INTEGER PRIMARY KEY, to_email TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE INDEX idx_mail_log_time ON mail_log (created_at);
      `);
      db.prepare("UPDATE plans SET active = 0 WHERE audience = 'partner'").run();
      // Someone who was only a channel partner stays a member, as an agent.
      db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) SELECT user_id, 'agent' FROM user_roles GROUP BY user_id HAVING COUNT(*) = 1 AND MAX(role) = 'channel_partner'").run();
      db.prepare("DELETE FROM user_roles WHERE role = 'channel_partner'").run();
    },
  },
  {
    // Owner packages for 15 days, 1, 3 and 6 months at 300 to 400 rupees a day,
    // still hidden. One that staff changed, showed or sold is left as it is.
    id: "024_owner_packages",
    up(db) {
      const old = { owner_featured: 49900, owner_premium: 99900, owner_boost: 149900 };
      const set = db.prepare(`UPDATE plans SET name = @name, description = @description, price_paise = @price, duration_days = @days, features = @features, entitlements = @entitlements, sort_order = @sort
        WHERE code = @code AND price_paise = @old AND active = 0 AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.plan_code = plans.code)`);
      const add = db.prepare(`INSERT OR IGNORE INTO plans (code, audience, name, description, price_paise, duration_days, gst_rate, features, entitlements, refund_policy, popular, active, sort_order)
        SELECT @code, 'owner', @name, @description, @price, @days, gst_rate, @features, @entitlements, ?, 0, 0, @sort FROM plans WHERE code = 'owner_boost'`);
      // On a new database migration 019 already added the row, with these prices.
      PACKAGES.filter((p) => p.audience === "owner" && p.price).forEach((p, i) => {
        const row = { code: p.code, name: p.name, description: p.description, price: p.price * 100, days: p.days, features: JSON.stringify(p.features), entitlements: JSON.stringify(p.entitlements), sort: 101 + i };
        if (old[p.code]) set.run({ ...row, old: old[p.code] });
        else add.run(row, REFUND_RULE);
      });
    },
  },
  {
    // Employees with their own ID and only the admin sections given to them.
    // People who had mail access become employees with that mail.
    id: "025_employees",
    up(db) {
      db.exec(`
        CREATE TABLE staff_profiles (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, number INTEGER NOT NULL UNIQUE, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '');
        CREATE TABLE staff_access (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, section TEXT NOT NULL, level TEXT NOT NULL CHECK (level IN ('view','edit','full')), PRIMARY KEY (user_id, section));
      `);
      db.prepare("SELECT id FROM users WHERE role = 'mail_staff' ORDER BY created_at").all().forEach((u, i) => db.prepare("INSERT INTO staff_profiles (user_id, number, code, title) VALUES (?, ?, ?, 'Mail')").run(u.id, 101 + i, `HQ${101 + i}`));
      db.prepare("UPDATE users SET role = 'staff' WHERE role = 'mail_staff'").run();
    },
  },
];
