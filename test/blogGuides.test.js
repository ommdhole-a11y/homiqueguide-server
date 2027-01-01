import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hg-guides-"));
process.env.JWT_SECRET ||= "test-secret-for-blog-guides-only-000000";
const { default: db } = await import("../src/db.js");
const { publicPostList, cleanHtml } = await import("../src/routes/blog.js");
const { SITE_GUIDES } = await import("../src/seed/siteGuides.js");
const { withoutSourceLinks } = await import("../src/lib/sourceLinks.js");

test("UK and US guides are in the database, complete and published", () => {
  assert.equal(SITE_GUIDES.length, 20);
  for (const region of ["UK", "US"]) {
    const live = new Map(publicPostList(region).map((p) => [p.slug, p]));
    for (const g of SITE_GUIDES.filter((x) => x.region === region)) {
      const p = live.get(g.slug);
      assert.ok(p, g.slug);
      assert.equal(p.category, g.category);
      assert.equal(p.date, g.date);
      assert.equal(p.updatedAt.slice(0, 10), g.updated);
      assert.equal(p.faqs.length, g.faqs.length);
      const text = (h) => h.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
      const saved = db.prepare("SELECT content FROM blog_posts WHERE region = ? AND slug = ?").get(region, g.slug).content;
      assert.equal(text(cleanHtml(saved)), text(g.content), `${g.slug}: no words lost`);
    }
  }
});

test("no article links to another website", () => {
  for (const r of db.prepare("SELECT slug, content FROM blog_posts").all()) {
    assert.equal(withoutSourceLinks(r.content), r.content.trim(), r.slug);
    assert.doesNotMatch(r.content, /href="https?:\/\/(?!([a-z0-9-]+\.)*homiqueguide\.com)/i, r.slug);
  }
});

test("source links go, words and our own links stay", () => {
  const html = '<p>See <a href="https://www.gov.uk/x">GOV.UK</a>, <a href="/calculators/roi">ROI</a> and <a href="https://uk.homiqueguide.com/blog">blog</a>.</p>\n<h2>Sources</h2>\n<p>Checked today.</p><ul><li><a href="https://a.b">A</a></li></ul><h2>Next</h2><p>Kept.</p>';
  assert.equal(withoutSourceLinks(html), '<p>See GOV.UK, <a href="/calculators/roi">ROI</a> and <a href="https://uk.homiqueguide.com/blog">blog</a>.</p>\n<h2>Next</h2><p>Kept.</p>');
  assert.equal(withoutSourceLinks("<h2>Sources of deposit money</h2><p>Kept.</p>"), "<h2>Sources of deposit money</h2><p>Kept.</p>");
  assert.equal(withoutSourceLinks('<p>x</p><a href="https://homiqueguide.com.evil.io/">y</a>'), "<p>x</p>y");
});
