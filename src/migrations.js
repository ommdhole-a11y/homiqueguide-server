import { SEED_BLOG_POSTS } from "./seed/blogPosts.js";
import { NEWS_SEED } from "./seed/newsSeed.js";
import { BLOG_REWRITES_DEC_2026 } from "./seed/blogRewrites.js";
import { PLATFORM_AI_MIGRATIONS } from "./migrations2.js";
import { COMMERCE_MIGRATIONS } from "./migrations3.js";
import { OUTREACH_MIGRATIONS } from "./migrations4.js";
import { SAFETY_MIGRATIONS } from "./migrations5.js";
import { BLOG_MIGRATIONS } from "./migrations6.js";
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
  {
    id: "002_platform",
    up(db) {
      // ---------- organizations (agency / developer) and teams
      db.exec(`
        CREATE TABLE IF NOT EXISTS organizations (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL CHECK (type IN ('agency','developer')),
          name TEXT NOT NULL,
          website TEXT NOT NULL DEFAULT '',
          rera_number TEXT NOT NULL DEFAULT '',
          gst_number TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          about TEXT NOT NULL DEFAULT '',
          logo_url TEXT NOT NULL DEFAULT '',
          lead_routing TEXT NOT NULL DEFAULT 'listing_owner',
          routing_cursor INTEGER NOT NULL DEFAULT 0,
          verified_at TEXT,
          created_by TEXT REFERENCES users(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );

        CREATE TABLE IF NOT EXISTS organization_members (
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK (role IN ('owner','admin','manager','agent')),
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (organization_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_org_members_user ON organization_members (user_id, status);

        CREATE TABLE IF NOT EXISTS invitations (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          email TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          invited_by TEXT REFERENCES users(id),
          expires_at TEXT NOT NULL,
          accepted_at TEXT,
          accepted_by TEXT,
          revoked_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_invitations_org ON invitations (organization_id);
      `);
      addColumn(db, "users", "active_role", "TEXT");
      addColumn(db, "user_profiles", "verified_at", "TEXT");

      // ---------- properties: ownership, details, location, moderation
      const propCols = {
        owner_user_id: "TEXT REFERENCES users(id)",
        organization_id: "TEXT REFERENCES organizations(id)",
        project_id: "TEXT",
        listed_by: "TEXT NOT NULL DEFAULT 'admin'",
        purpose: "TEXT NOT NULL DEFAULT 'sale'",
        category: "TEXT NOT NULL DEFAULT 'residential'",
        bhk: "INTEGER",
        balconies: "INTEGER",
        furnishing: "TEXT NOT NULL DEFAULT ''",
        floor_no: "INTEGER",
        total_floors: "INTEGER",
        facing: "TEXT NOT NULL DEFAULT ''",
        carpet_area: "REAL",
        super_area: "REAL",
        plot_area: "REAL",
        area_unit: "TEXT NOT NULL DEFAULT 'sqft'",
        price_negotiable: "INTEGER NOT NULL DEFAULT 0",
        maintenance: "REAL",
        deposit: "REAL",
        possession: "TEXT NOT NULL DEFAULT ''",
        property_age: "TEXT NOT NULL DEFAULT ''",
        locality: "TEXT NOT NULL DEFAULT ''",
        address: "TEXT NOT NULL DEFAULT ''",
        pincode: "TEXT NOT NULL DEFAULT ''",
        latitude: "REAL",
        longitude: "REAL",
        video_url: "TEXT NOT NULL DEFAULT ''",
        cover_url: "TEXT NOT NULL DEFAULT ''",
        moderation_status: "TEXT NOT NULL DEFAULT 'approved'",
        moderation_note: "TEXT NOT NULL DEFAULT ''",
        submitted_at: "TEXT",
        approved_at: "TEXT",
        paused: "INTEGER NOT NULL DEFAULT 0",
        views: "INTEGER NOT NULL DEFAULT 0",
        created_by: "TEXT",
        deleted_at: "TEXT",
      };
      for (const [c, d] of Object.entries(propCols)) addColumn(db, "properties", c, d);

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_properties_owner ON properties (owner_user_id, deleted_at);
        CREATE INDEX IF NOT EXISTS idx_properties_org ON properties (organization_id, deleted_at);
        CREATE INDEX IF NOT EXISTS idx_properties_moderation ON properties (moderation_status, submitted_at);

        CREATE TABLE IF NOT EXISTS property_media (
          id TEXT PRIMARY KEY,
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('image','floor_plan','document')),
          url TEXT NOT NULL,
          caption TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_property_media ON property_media (property_id, kind, sort_order);

        CREATE TABLE IF NOT EXISTS moderation_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          actor_id TEXT,
          action TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_moderation_property ON moderation_events (property_id, created_at);

        CREATE TABLE IF NOT EXISTS property_views (
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          day TEXT NOT NULL,
          visitor_hash TEXT NOT NULL,
          PRIMARY KEY (property_id, day, visitor_hash)
        );

        CREATE TABLE IF NOT EXISTS saved_properties (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, property_id)
        );

        CREATE TABLE IF NOT EXISTS property_reports (
          id TEXT PRIMARY KEY,
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          reporter_user_id TEXT,
          reason TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
          resolution_note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          resolved_at TEXT
        );
      `);

      // ---------- leads CRM
      const leadCols = {
        property_id: "TEXT REFERENCES properties(id) ON DELETE SET NULL",
        project_id: "TEXT",
        owner_user_id: "TEXT REFERENCES users(id)",
        organization_id: "TEXT REFERENCES organizations(id)",
        assigned_to: "TEXT REFERENCES users(id)",
        buyer_user_id: "TEXT REFERENCES users(id)",
        partner_user_id: "TEXT REFERENCES users(id)",
        stage: "TEXT NOT NULL DEFAULT 'new'",
        budget: "TEXT NOT NULL DEFAULT ''",
        next_follow_up_at: "TEXT",
        updated_at: "TEXT",
        deleted_at: "TEXT",
      };
      for (const [c, d] of Object.entries(leadCols)) addColumn(db, "leads", c, d);

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_leads_owner ON leads (owner_user_id, deleted_at);
        CREATE INDEX IF NOT EXISTS idx_leads_assigned ON leads (assigned_to, deleted_at);
        CREATE INDEX IF NOT EXISTS idx_leads_org ON leads (organization_id, deleted_at);
        CREATE INDEX IF NOT EXISTS idx_leads_partner ON leads (partner_user_id);
        CREATE INDEX IF NOT EXISTS idx_leads_buyer ON leads (buyer_user_id);
        CREATE INDEX IF NOT EXISTS idx_leads_dupe ON leads (phone, property_id, created_at);

        CREATE TABLE IF NOT EXISTS lead_activities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          actor_id TEXT,
          kind TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          meta TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_lead_activities ON lead_activities (lead_id, created_at);

        CREATE TABLE IF NOT EXISTS site_visits (
          id TEXT PRIMARY KEY,
          lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          property_id TEXT,
          scheduled_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','cancelled','no_show')),
          notes TEXT NOT NULL DEFAULT '',
          outcome TEXT NOT NULL DEFAULT '',
          assigned_to TEXT REFERENCES users(id),
          created_by TEXT,
          reminded_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_site_visits ON site_visits (assigned_to, scheduled_at);

        CREATE TABLE IF NOT EXISTS follow_ups (
          id TEXT PRIMARY KEY,
          lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          due_at TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          done_at TEXT,
          assigned_to TEXT REFERENCES users(id),
          created_by TEXT,
          notified_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_follow_ups ON follow_ups (assigned_to, done_at, due_at);

        -- ---------- notifications
        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          link TEXT NOT NULL DEFAULT '',
          read_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, read_at, created_at);

        CREATE TABLE IF NOT EXISTS notification_preferences (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          email INTEGER NOT NULL DEFAULT 1,
          sms INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, kind)
        );

        -- ---------- developer projects, inventory, bookings
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          name TEXT NOT NULL,
          city TEXT NOT NULL DEFAULT '',
          locality TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          rera_number TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'under_construction' CHECK (status IN ('upcoming','under_construction','ready')),
          possession_date TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          price_from REAL,
          price_to REAL,
          amenities TEXT NOT NULL DEFAULT '[]',
          cover_url TEXT NOT NULL DEFAULT '',
          partner_commission_pct REAL NOT NULL DEFAULT 0,
          created_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_projects_org ON projects (organization_id, deleted_at);

        CREATE TABLE IF NOT EXISTS project_units (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          tower TEXT NOT NULL DEFAULT '',
          floor_no INTEGER,
          unit_no TEXT NOT NULL,
          bhk INTEGER,
          carpet_area REAL,
          price REAL,
          status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','hold','booked','sold')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (project_id, tower, unit_no)
        );

        CREATE TABLE IF NOT EXISTS bookings (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id),
          unit_id TEXT REFERENCES project_units(id),
          lead_id TEXT REFERENCES leads(id),
          partner_user_id TEXT REFERENCES users(id),
          buyer_name TEXT NOT NULL,
          buyer_phone TEXT NOT NULL DEFAULT '',
          amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','cancelled')),
          booked_at TEXT NOT NULL DEFAULT (date('now')),
          created_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_bookings_project ON bookings (project_id);

        -- ---------- channel partners
        CREATE TABLE IF NOT EXISTS channel_partners (
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          partner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (organization_id, partner_user_id)
        );

        CREATE TABLE IF NOT EXISTS commissions (
          id TEXT PRIMARY KEY,
          booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
          organization_id TEXT NOT NULL REFERENCES organizations(id),
          partner_user_id TEXT NOT NULL REFERENCES users(id),
          amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','cancelled')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        -- agency brokerage on closed deals
        CREATE TABLE IF NOT EXISTS deals (
          id TEXT PRIMARY KEY,
          lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          organization_id TEXT,
          agent_user_id TEXT,
          deal_value REAL NOT NULL DEFAULT 0,
          brokerage REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','received')),
          closed_at TEXT NOT NULL DEFAULT (date('now')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        -- ---------- verification of agents / companies (RERA)
        CREATE TABLE IF NOT EXISTS verification_requests (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          organization_id TEXT,
          kind TEXT NOT NULL DEFAULT 'rera',
          details TEXT NOT NULL DEFAULT '{}',
          document_url TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
          review_note TEXT NOT NULL DEFAULT '',
          reviewed_by TEXT,
          reviewed_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);

      // Existing company accounts get their organization now.
      const companies = db
        .prepare(
          `SELECT u.id, r.role, p.company_name, p.company_website, p.rera_number, p.gst_number, p.city, u.name
           FROM users u JOIN user_roles r ON r.user_id = u.id LEFT JOIN user_profiles p ON p.user_id = u.id
           WHERE r.role IN ('agency','developer')
             AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.user_id = u.id)`
        )
        .all();
      for (const c of companies) {
        const orgId = `org_${c.id}`;
        db.prepare(
          `INSERT INTO organizations (id, type, name, website, rera_number, gst_number, city, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(orgId, c.role, c.company_name || c.name, c.company_website || "", c.rera_number || "", c.gst_number || "", c.city || "", c.id);
        db.prepare("INSERT INTO organization_members (organization_id, user_id, role) VALUES (?, ?, 'owner')").run(orgId, c.id);
      }
    },
  },
  {
    // New-project listings next to sale and rent, unit ranges, and a record of
    // every stored image so unused ones can be removed from any storage.
    id: "003_listing_types_and_media",
    up(db) {
      const cols = {
        price_max: "REAL",
        area_max: "REAL",
        rera_number: "TEXT NOT NULL DEFAULT ''",
        project_status: "TEXT NOT NULL DEFAULT ''",
        possession_date: "TEXT NOT NULL DEFAULT ''",
        configurations: "TEXT NOT NULL DEFAULT '[]'",
        total_units: "INTEGER",
        total_towers: "INTEGER",
        project_area: "REAL",
        builder_name: "TEXT NOT NULL DEFAULT ''",
      };
      for (const [c, d] of Object.entries(cols)) addColumn(db, "properties", c, d);
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_properties_purpose ON properties (region, purpose, status);
        CREATE TABLE IF NOT EXISTS media_files (
          key TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          bytes INTEGER NOT NULL DEFAULT 0,
          created_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_media_files_created ON media_files (created_at);
      `);
    },
  },
  {
    // Who buyers call / WhatsApp about a listing. Empty means "use the lister's
    // account phone". Numbers are only handed out through the contact endpoint.
    id: "004_listing_contact",
    up(db) {
      addColumn(db, "properties", "contact_name", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "properties", "contact_phone", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "properties", "whatsapp_phone", "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    // Rental listings: when it can be moved into, and who the owner prefers.
    id: "005_rent_details",
    up(db) {
      addColumn(db, "properties", "available_from", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "properties", "preferred_tenants", "TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    // Possession is a buying detail; rentals, projects and plots never show it.
    id: "006_no_possession_for_rent",
    up(db) {
      db.prepare("UPDATE properties SET possession = '' WHERE possession <> '' AND (purpose <> 'sale' OR category = 'land')").run();
    },
  },
  {
    // Blog posts (written in the site code) get views, likes and comments here.
    // post_key is "region:category/slug".
    id: "007_blog_engagement",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS blog_stats (
          post_key TEXT PRIMARY KEY,
          views INTEGER NOT NULL DEFAULT 0,
          likes INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS blog_views (
          post_key TEXT NOT NULL,
          day TEXT NOT NULL,
          visitor_hash TEXT NOT NULL,
          PRIMARY KEY (post_key, day, visitor_hash)
        );
        CREATE TABLE IF NOT EXISTS blog_likes (
          post_key TEXT NOT NULL,
          who TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (post_key, who)
        );
        CREATE TABLE IF NOT EXISTS blog_comments (
          id TEXT PRIMARY KEY,
          post_key TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_blog_comments_post ON blog_comments (post_key, created_at);
      `);
    },
  },
  {
    // Blog posts move from the site code into the database, managed in the admin.
    // The starting articles are added once (see seed/blogPosts.js).
    id: "008_blog_posts",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS blog_posts (
          id TEXT PRIMARY KEY,
          region TEXT NOT NULL,
          category TEXT NOT NULL,
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          excerpt TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT '',
          cover_url TEXT NOT NULL DEFAULT '',
          cover_alt TEXT NOT NULL DEFAULT '',
          author TEXT NOT NULL DEFAULT 'HomiqueGuide Editorial',
          meta_title TEXT NOT NULL DEFAULT '',
          meta_description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft',
          published_at TEXT NOT NULL,
          faqs TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (region, slug)
        );
        CREATE INDEX IF NOT EXISTS idx_blog_posts_list ON blog_posts (region, status, published_at);
      `);
      const insert = db.prepare(`INSERT OR IGNORE INTO blog_posts (id, region, category, slug, title, excerpt, content,
        meta_title, meta_description, status, published_at, faqs) VALUES (?, 'India', ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`);
      for (const p of SEED_BLOG_POSTS) {
        insert.run(`seed-${p.slug}`, p.category, p.slug, p.title, p.excerpt, p.content.trim(), p.metaTitle, p.metaDescription, p.date, JSON.stringify(p.faqs || []));
      }
    },
  },
  {
    // December 2026 rewrite of the eight starting articles: current rules and
    // rates, more FAQs, and internal links (see seed/blogRewrites.js).
    id: "009_blog_rewrite_dec_2026",
    up(db) {
      const update = db.prepare(`UPDATE blog_posts SET title = ?, excerpt = ?, content = ?, meta_title = ?,
        meta_description = ?, faqs = ?, updated_at = datetime('now') WHERE region = 'India' AND slug = ?`);
      for (const p of BLOG_REWRITES_DEC_2026) {
        update.run(p.title, p.excerpt, p.content.trim(), p.metaTitle, p.metaDescription, JSON.stringify(p.faqs), p.slug);
      }
    },
  },
  {
    // Sale details Indian buyers ask first: new booking or resale, ownership,
    // parking, and extra rooms.
    id: "010_sale_details",
    up(db) {
      addColumn(db, "properties", "transaction_type", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "properties", "ownership", "TEXT NOT NULL DEFAULT ''");
      addColumn(db, "properties", "covered_parking", "INTEGER");
      addColumn(db, "properties", "open_parking", "INTEGER");
      addColumn(db, "properties", "other_rooms", "TEXT NOT NULL DEFAULT '[]'");
    },
  },
  {
    // News & Insights: dated news stories, separate from the evergreen blog,
    // with a named source, key points and a lead-story flag. Seeded with
    // real, sourced stories for each region (December 2026).
    id: "011_news_posts",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS news_posts (
          id TEXT PRIMARY KEY,
          region TEXT NOT NULL,
          category TEXT NOT NULL,
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          excerpt TEXT NOT NULL DEFAULT '',
          key_points TEXT NOT NULL DEFAULT '[]',
          content TEXT NOT NULL DEFAULT '',
          cover_url TEXT NOT NULL DEFAULT '',
          cover_alt TEXT NOT NULL DEFAULT '',
          author TEXT NOT NULL DEFAULT 'HomiqueGuide News Desk',
          source_name TEXT NOT NULL DEFAULT '',
          source_url TEXT NOT NULL DEFAULT '',
          breaking INTEGER NOT NULL DEFAULT 0,
          featured INTEGER NOT NULL DEFAULT 0,
          meta_title TEXT NOT NULL DEFAULT '',
          meta_description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'draft',
          published_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (region, slug)
        );
        CREATE INDEX IF NOT EXISTS idx_news_posts_list ON news_posts (region, status, published_at);
      `);
      const insert = db.prepare(`INSERT OR IGNORE INTO news_posts (id, region, category, slug, title, excerpt, key_points,
        content, author, source_name, source_url, breaking, featured, status, published_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'HomiqueGuide News Desk', ?, ?, ?, ?, 'published', ?, ?)`);
      for (const n of NEWS_SEED) {
        insert.run(`seed-news-${n.slug}`, n.region, n.category, n.slug, n.title, n.excerpt, JSON.stringify(n.keyPoints || []),
          n.content.trim(), n.sourceName, n.sourceUrl, n.breaking || 0, n.featured || 0, n.date, n.date);
      }
    },
  },
  {
    // Listing engagement counts for owners and admins: shares, WhatsApp and
    // call clicks, one per visitor per listing per day (hashed, no cookies).
    // Earlier WhatsApp and call clicks are counted from the leads they made.
    id: "012_property_engagement",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS property_events (
          property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          day TEXT NOT NULL,
          visitor_hash TEXT NOT NULL,
          PRIMARY KEY (property_id, kind, day, visitor_hash)
        );
      `);
      addColumn(db, "properties", "shares", "INTEGER NOT NULL DEFAULT 0");
      addColumn(db, "properties", "whatsapp_clicks", "INTEGER NOT NULL DEFAULT 0");
      addColumn(db, "properties", "call_clicks", "INTEGER NOT NULL DEFAULT 0");
      db.exec(`
        UPDATE properties SET
          whatsapp_clicks = (SELECT COUNT(*) FROM leads l WHERE l.property_id = properties.id AND l.source = 'whatsapp_click'),
          call_clicks = (SELECT COUNT(*) FROM leads l WHERE l.property_id = properties.id AND l.source = 'call_click');
      `);
    },
  },
  ...PLATFORM_AI_MIGRATIONS(addColumn),
  ...COMMERCE_MIGRATIONS(addColumn),
  ...OUTREACH_MIGRATIONS,
  ...SAFETY_MIGRATIONS,
  ...BLOG_MIGRATIONS,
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
