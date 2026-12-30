// What an employee may open in the admin panel. The admin ticks sections on
// the Employees page; requireAuth asks mayOpen() on every request. Anything
// not listed here (employees, audit log, sales settings) is for admins only.
import db from "../db.js";

export const LEVELS = ["view", "edit", "full"]; // look, change, change and delete

// key, name in the panel, group, API paths. A path covers everything below it.
export const SECTIONS = [
  ["dashboard", "Dashboard totals", "Website", ["/api/dashboard"]],
  ["properties", "Properties", "Website", ["/api/properties", "/api/admin/listings"]],
  ["leads", "Leads", "Website", ["/api/leads"]],
  ["banners", "Banners", "Website", ["/api/banners"]],
  ["blog", "Blog", "Website", ["/api/blog"]],
  ["news", "News & Insights", "Website", ["/api/news"]],
  ["faqs", "FAQs", "Website", ["/api/faqs"]],
  ["seo", "SEO pages", "Website", ["/api/seo-pages"]],
  ["settings", "Website settings", "Website", ["/api/settings"]],
  ["moderation", "Listing moderation", "Members", ["/api/admin/moderation", "/api/admin/properties"]],
  ["members", "Members", "Members", ["/api/admin/users", "/api/admin/organizations"]],
  ["verifications", "Verification papers", "Members", ["/api/admin/verifications"]],
  ["reports", "Reported listings", "Members", ["/api/admin/reports"]],
  ["flagged", "Flagged members", "Members", ["/api/admin/flagged-users"]],
  ["rera", "RERA numbers", "Members", ["/api/admin/rera"]],
  ["builders", "Builder pages", "Members", ["/api/admin/builders"]],
  ["whatsapp", "WhatsApp messages", "Business", ["/api/admin/whatsapp"]],
  ["prices", "Package prices", "Business", ["/api/admin/plans"]],
  ["packages", "Packages & payments", "Business", ["/api/admin/orders", "/api/admin/subscriptions", "/api/admin/lead-disputes", "/api/admin/promotions", "/api/admin/coupons", "/api/admin/sales"]],
  ["rates", "Rates & scores", "Business", ["/api/admin/config/trust_weights", "/api/admin/config/bank_rates", "/api/admin/config/stamp_duty"]],
  ["storage", "Image storage", "Business", ["/api/admin/storage"]],
  ["usage", "AI & WhatsApp usage", "Business", ["/api/admin/usage", "/api/admin/metrics"]],
].map(([key, label, group, paths]) => ({ key, label, group, paths }));
export const SECTION_KEYS = SECTIONS.map((s) => s.key);

// Sections that also need to read something from another one.
const ALSO_READ = { packages: ["/api/admin/plans", "/api/admin/config/commerce", "/api/admin/config/lead_rules", "/api/admin/config/recommend"] };
// Who may upload: any one of these sections, by ?scope=
const UPLOAD = { properties: ["properties"], document: ["properties"], blog: ["blog", "news"], banners: ["banners", "builders"] };

export const accessOf = (userId) => Object.fromEntries(db.prepare("SELECT section, level FROM staff_access WHERE user_id = ?").all(userId).map((r) => [r.section, r.level]));
const under = (path, list) => list.some((p) => path === p || path.startsWith(`${p}/`));

// null when allowed, else the reason.
export function refusal(access, req) {
  const path = (req.baseUrl + req.path).toLowerCase().replace(/\/+$/, "");
  const read = req.method === "GET" || req.method === "HEAD";
  const has = (key, level) => LEVELS.indexOf(access[key]) >= LEVELS.indexOf(level);
  if (read && path === "/api/admin/overview") return null; // sidebar counts, cut to the person's sections there
  if (path === "/api/uploads") {
    const need = UPLOAD[req.query.scope] || UPLOAD.banners;
    return need.some((k) => has(k, "edit")) ? null : "Your account cannot upload here.";
  }
  if (read && Object.entries(ALSO_READ).some(([k, list]) => has(k, "view") && under(path, list))) return null;
  const section = SECTIONS.find((s) => under(path, s.paths));
  if (!section || !has(section.key, "view")) return "Your account cannot open this. Ask the admin for access.";
  if (read || has(section.key, req.method === "DELETE" ? "full" : "edit")) return null;
  return req.method === "DELETE" ? `Your account cannot delete in ${section.label}.` : `Your account can only look at ${section.label}, not change it.`;
}
export const sectionOf = (path) => SECTIONS.find((s) => under(path.toLowerCase(), s.paths))?.label || (under(path, ["/api/admin/mail"]) ? "Mails" : "Upload");
