// Marketplace intelligence (AI router, trust, chat, visits, alerts, packages).
// Same rules as migrations.js: never edit one that has shipped.

export const PLATFORM_AI_MIGRATIONS = (addColumn) => [
  {
    id: "013_ai_trust_and_packages",
    up(db) {
      const props = {
        trust_score: "INTEGER NOT NULL DEFAULT 0",
        price_label: "TEXT NOT NULL DEFAULT ''",
        price_diff_pct: "REAL",
        featured_until: "TEXT",
        review_flags: "TEXT NOT NULL DEFAULT '[]'",
        rera_check: "TEXT NOT NULL DEFAULT ''",
        rera_checked_at: "TEXT",
        rera_completion: "TEXT NOT NULL DEFAULT ''",
        embedding: "BLOB",
        embedding_key: "TEXT NOT NULL DEFAULT ''",
      };
      for (const [c, d] of Object.entries(props)) addColumn(db, "properties", c, d);
      addColumn(db, "media_files", "phash", "TEXT");
      addColumn(db, "property_reports", "reporter_hash", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "users", "needs_review", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "leads", "score", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "leads", "score_reason", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "site_visits", "mode", "TEXT NOT NULL DEFAULT 'in_person'");
      addColumn(db, "site_visits", "video_link", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "site_visits", "buyer_user_id", "TEXT");
      db.exec(`
        CREATE TABLE app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));

        CREATE TABLE ai_cache (
          hash TEXT PRIMARY KEY, task TEXT NOT NULL, model TEXT NOT NULL, response TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE ai_usage (
          day TEXT NOT NULL, provider TEXT NOT NULL, task TEXT NOT NULL,
          calls INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day, provider, task)
        );
        CREATE TABLE usage_limits (day TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, who, kind));

        CREATE TABLE trust_signals (
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          signal TEXT NOT NULL, points INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (property_id, signal)
        );

        CREATE TABLE locality_stats (
          city TEXT NOT NULL COLLATE NOCASE, locality TEXT NOT NULL COLLATE NOCASE, purpose TEXT NOT NULL, category TEXT NOT NULL,
          median_sqft REAL NOT NULL, samples INTEGER NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (city, locality, purpose, category)
        );
        CREATE TABLE locality_info (
          city TEXT NOT NULL COLLATE NOCASE, locality TEXT NOT NULL COLLATE NOCASE,
          latitude REAL, longitude REAL, amenities TEXT NOT NULL DEFAULT '', amenities_at TEXT,
          summary TEXT NOT NULL DEFAULT '', summary_key TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (city, locality)
        );

        CREATE TABLE chat_threads (
          id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          buyer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          lister_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')), last_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (property_id, buyer_id)
        );
        CREATE TABLE chat_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
          sender_id TEXT NOT NULL, body TEXT NOT NULL, flags TEXT NOT NULL DEFAULT '[]',
          read_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX idx_chat_messages ON chat_messages (thread_id, id);
        CREATE INDEX idx_chat_threads_lister ON chat_threads (lister_id, last_at);
        CREATE INDEX idx_chat_threads_buyer ON chat_threads (buyer_id, last_at);

        CREATE TABLE visit_slots (
          id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          starts_at TEXT NOT NULL, visit_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (property_id, starts_at)
        );

        CREATE TABLE saved_searches (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          label TEXT NOT NULL, filters TEXT NOT NULL, email INTEGER NOT NULL DEFAULT 1,
          token TEXT NOT NULL UNIQUE, last_sent_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE search_alerts (
          search_id TEXT NOT NULL REFERENCES saved_searches(id) ON DELETE CASCADE,
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          price REAL NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (search_id, property_id)
        );

        CREATE TABLE phone_verifications (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          code_hash TEXT NOT NULL UNIQUE, phone TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE wa_messages (id TEXT PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        CREATE TABLE wa_usage (month TEXT PRIMARY KEY, sent INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE wa_contacts (phone TEXT PRIMARY KEY, last_in_at TEXT NOT NULL, draft TEXT NOT NULL DEFAULT '');

        CREATE TABLE brochure_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT, property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          page INTEGER NOT NULL, body TEXT NOT NULL, embedding BLOB
        );
        CREATE INDEX idx_brochure ON brochure_chunks (property_id);

        CREATE TABLE plans (
          code TEXT PRIMARY KEY, audience TEXT NOT NULL CHECK (audience IN ('owner','agent','developer')),
          name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price REAL, duration_days INTEGER NOT NULL DEFAULT 30,
          features TEXT NOT NULL DEFAULT '[]', entitlements TEXT NOT NULL DEFAULT '{}', refund_policy TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE subscriptions (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, plan_code TEXT NOT NULL REFERENCES plans(code),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','rejected','expired','refund_due','refunded')),
          amount REAL NOT NULL DEFAULT 0, utr TEXT NOT NULL DEFAULT '', entitlements TEXT NOT NULL DEFAULT '{}',
          note TEXT NOT NULL DEFAULT '', starts_at TEXT, ends_at TEXT, reminded_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX idx_subscriptions_utr ON subscriptions (utr) WHERE utr <> '';
        CREATE INDEX idx_subscriptions_user ON subscriptions (user_id, status);
      `);
      // Prices are decided later: NULL shows "Contact us".
      const plan = db.prepare("INSERT INTO plans (code, audience, name, description, features, entitlements, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)");
      [
        ["seller_boost", "owner", "Seller Boost", "More people see your home.", ["Top placement in search", "Featured tag", "Lead alerts"], { featured_count: 1 }],
        ["seller_plus", "owner", "Seller Plus", "Boost, plus help from our team.", ["Everything in Seller Boost", "Listing reviewed and improved by our team"], { featured_count: 2 }],
        ["assured_sell", "owner", "Assured Sell", "Advisor help until your home is shown to real buyers.", ["Advisor help", "Document check", "Refund rule tied to completed visits"], { featured_count: 1, target_visits: 5 }],
        ["agent_starter", "agent", "Agent Starter", "For a single agent.", ["Featured listings", "AI lead score"], { featured_count: 3, ai_lead_score: true }],
        ["agent_pro", "agent", "Agent Pro", "For busy agents.", ["More featured listings", "AI lead score", "CSV export"], { featured_count: 10, ai_lead_score: true, crm_export: true }],
        ["agency", "agent", "Agency", "For teams.", ["Most featured listings", "AI lead score", "CSV export"], { featured_count: 25, ai_lead_score: true, crm_export: true }],
        ["project_launch", "developer", "Project Launch", "One project, launched well.", ["Featured project page", "RERA check shown", "Brochure Q&A"], { featured_count: 1, project_qa: true, ai_lead_score: true }],
        ["launch_pro", "developer", "Launch Pro", "Several projects.", ["Everything in Project Launch", "More featured projects", "CSV export"], { featured_count: 5, project_qa: true, ai_lead_score: true, crm_export: true }],
      ].forEach(([code, audience, name, d, f, e], i) => plan.run(code, audience, name, d, JSON.stringify(f), JSON.stringify(e), i));
    },
  },
  {
    // Where each person is in the WhatsApp chat (search or property upload).
    id: "014_whatsapp_flows",
    up(db) {
      addColumn(db, "wa_contacts", "name", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "wa_contacts", "step", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "wa_contacts", "data", "TEXT NOT NULL DEFAULT '{}'");
      addColumn(db, "wa_contacts", "state_at", "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    // The last few lines of each WhatsApp chat, so "the second one" makes sense.
    id: "015_whatsapp_memory",
    up(db) {
      addColumn(db, "wa_contacts", "chat", "TEXT NOT NULL DEFAULT '[]'");
    },
  },
  {
    // The owner answered this person from the WhatsApp app: the bot waits.
    id: "016_whatsapp_human",
    up(db) {
      addColumn(db, "wa_contacts", "human_until", "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    // Messages we start on WhatsApp (lib/waCampaign.js).
    id: "017_whatsapp_messages",
    up(db) {
      db.exec(`
        CREATE TABLE wa_optin (
          phone TEXT PRIMARY KEY, user_id TEXT, name TEXT NOT NULL DEFAULT '', source TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '', opted_at TEXT NOT NULL, opted_out_at TEXT
        );
        CREATE TABLE wa_campaigns (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, template TEXT NOT NULL, consent_note TEXT NOT NULL,
          created_by TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE wa_outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, rank INTEGER NOT NULL, phone TEXT NOT NULL, ref TEXT NOT NULL,
          template TEXT NOT NULL, params TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', campaign_id TEXT,
          status TEXT NOT NULL DEFAULT 'queued', error TEXT NOT NULL DEFAULT '', wamid TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL, expires_at TEXT NOT NULL, sent_at TEXT,
          UNIQUE (kind, phone, ref)
        );
        CREATE INDEX idx_wa_outbox_queue ON wa_outbox (status, rank, id);
        CREATE INDEX idx_wa_outbox_phone ON wa_outbox (phone, sent_at);
        CREATE INDEX idx_wa_outbox_wamid ON wa_outbox (wamid);
        CREATE INDEX idx_wa_outbox_campaign ON wa_outbox (campaign_id, status);
        CREATE TABLE user_views (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          last_at TEXT NOT NULL, PRIMARY KEY (user_id, property_id)
        );
        CREATE TABLE package_intents (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, plan_code TEXT NOT NULL REFERENCES plans(code) ON DELETE CASCADE,
          opened_at TEXT NOT NULL, PRIMARY KEY (user_id, plan_code)
        );
      `);
    },
  },
  {
    id: "018_places_approvals_profile",
    up(db) {
      addColumn(db, "properties", "state", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "properties", "approvals", "TEXT NOT NULL DEFAULT '[]'");
      addColumn(db, "user_profiles", "state", "TEXT NOT NULL DEFAULT ''");
    },
  },
];
