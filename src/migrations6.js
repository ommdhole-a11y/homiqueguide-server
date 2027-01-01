import { SITE_GUIDES } from "./seed/siteGuides.js";
import { BLOG_BATCH_1 } from "./seed/blogBatch1.js";
import { BLOG_BATCH_2 } from "./seed/blogBatch2.js";
import { BLOG_BATCH_3 } from "./seed/blogBatch3.js";
import { withoutSourceLinks } from "./lib/sourceLinks.js";

export const BLOG_MIGRATIONS = [
  {
    // The UK and US guides move from the site code into the database, so the admin
    // panel lists every post that is on the websites.
    id: "blog_001_site_guides",
    up(db) {
      const insert = db.prepare(`INSERT OR IGNORE INTO blog_posts (id, region, category, slug, title, excerpt, content, author,
        meta_title, meta_description, status, published_at, faqs, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)`);
      for (const p of SITE_GUIDES) {
        insert.run(`seed-${p.region.toLowerCase()}-${p.slug}`, p.region, p.category, p.slug, p.title, p.excerpt, p.content, p.author,
          p.metaTitle, p.metaDescription, p.date, JSON.stringify(p.faqs || []), `${p.date} 00:00:00`, `${p.updated || p.date} 00:00:00`);
      }
    },
  },
  {
    // Source links come out of every article (owner's decision, January 2027).
    id: "blog_002_no_source_links",
    up(db) {
      const update = db.prepare("UPDATE blog_posts SET content = ? WHERE id = ?");
      for (const r of db.prepare("SELECT id, content FROM blog_posts").all()) {
        const content = withoutSourceLinks(r.content);
        if (content !== r.content) update.run(content, r.id);
      }
    },
  },
  {
    // Ten guides rewritten for search (January 2027). URL, cover, author and publish date stay.
    id: "blog_003_batch_1",
    up(db) {
      const update = db.prepare(`UPDATE blog_posts SET title = ?, excerpt = ?, content = ?, meta_title = ?, meta_description = ?, faqs = ?,
        updated_at = datetime('now') WHERE region = ? AND slug = ?`);
      for (const p of BLOG_BATCH_1) update.run(p.title, p.excerpt, p.content, p.metaTitle, p.metaDescription, JSON.stringify(p.faqs), p.region, p.slug);
    },
  },
  {
    // Twenty-three more guides rewritten for search (January 2027). URL, cover, author and publish date stay.
    id: "blog_004_batch_2",
    up(db) {
      const update = db.prepare(`UPDATE blog_posts SET title = ?, excerpt = ?, content = ?, meta_title = ?, meta_description = ?, faqs = ?,
        updated_at = datetime('now') WHERE region = ? AND slug = ?`);
      for (const p of BLOG_BATCH_2) update.run(p.title, p.excerpt, p.content, p.metaTitle, p.metaDescription, JSON.stringify(p.faqs), p.region, p.slug);
    },
  },
  {
    // Six more guides edited, and a formatting repair for six batch 2 guides. URL, cover, author and publish date stay.
    id: "blog_005_batch_3",
    up(db) {
      const update = db.prepare(`UPDATE blog_posts SET title = ?, excerpt = ?, content = ?, meta_title = ?, meta_description = ?, faqs = ?,
        updated_at = datetime('now') WHERE region = ? AND slug = ?`);
      for (const p of BLOG_BATCH_3) update.run(p.title, p.excerpt, p.content, p.metaTitle, p.metaDescription, JSON.stringify(p.faqs), p.region, p.slug);
    },
  },
];
