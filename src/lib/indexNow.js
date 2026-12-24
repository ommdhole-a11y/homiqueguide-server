// Tells Bing, Yandex and the other IndexNow search engines about new and changed
// pages (Yahoo and DuckDuckGo use Bing's index). Google does not take part.
// The key is public on purpose: each site serves it at /<key>.txt.
import db from "../db.js";

const KEY = "54ddd5d364a05880064f2b74552fe045";
const HOSTS = ["homiqueguide.com", "uk.homiqueguide.com", "us.homiqueguide.com"];

const text = async (url, get) => {
  const r = await get(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.text();
};

// { url: lastmod } for every page in a site's sitemaps.
export async function sitemapPages(host, get = fetch) {
  const index = await text(`https://${host}/sitemap.xml`, get);
  const pages = {};
  for (const [, file] of index.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const xml = await text(file, get);
    for (const [, block] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1].replace(/&amp;/g, "&");
      if (!loc?.startsWith(`https://${host}/`)) continue;
      pages[loc] = block.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1] || pages[loc] || "";
    }
  }
  return pages;
}

export async function submitChanged(host, get = fetch) {
  const id = `indexnow:${host}`;
  const known = JSON.parse(db.prepare("SELECT value FROM app_config WHERE key = ?").get(id)?.value || "{}");
  const pages = await sitemapPages(host, get);
  const urlList = Object.keys(pages).filter((u) => known[u] !== pages[u]);
  if (!urlList.length) return 0;
  const r = await get("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host, key: KEY, keyLocation: `https://${host}/${KEY}.txt`, urlList: urlList.slice(0, 10_000) }),
    signal: AbortSignal.timeout(20_000),
  });
  // Nothing is remembered unless it was accepted, so the next run tries again.
  if (!r.ok) throw new Error(`IndexNow answered ${r.status} for ${host}`);
  db.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(id, JSON.stringify(pages));
  console.log(`IndexNow: ${urlList.length} pages sent for ${host} (${r.status})`);
  return urlList.length;
}

export async function runIndexNow() {
  if (process.env.NODE_ENV !== "production") return;
  for (const host of HOSTS) {
    await submitChanged(host).catch((e) => console.error("IndexNow failed:", e.message));
  }
}
