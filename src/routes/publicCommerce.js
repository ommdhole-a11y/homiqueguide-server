// Public: packages on sale, callback requests, partner applications, broker
// pages and payment webhooks. Mounted at /api/public.
import { Router } from "express";
import db from "../db.js";
import { mapProperties } from "../mappers.js";
import { parseCookies, rateLimit } from "../lib/security.js";
import { loadAccount } from "../lib/accounts.js";
import { cleanString, normalizeEmail, normalizePhone } from "../lib/validate.js";
import { getConfig } from "../lib/config.js";
import { hasEntitlement, mapPlan } from "../lib/plans.js";
import { canBuy, handleEvent } from "../lib/commerce.js";
import { builderProjects, mapBuilder, publicBuilder } from "../lib/builders.js";
import { qrCard } from "../lib/qrCard.js";
import { recommend } from "../lib/recommend.js";
import { apply } from "../lib/partners.js";
import { addActivity } from "../lib/leads.js";
import { notify } from "../lib/notify.js";
import { sendEmail } from "../services/email.js";
import { createLead } from "./leads.js";

const router = Router();

router.get("/india/plans", (_req, res) => {
  const { definition, delivery, unused, reportDays } = getConfig("lead_rules");
  res.json({ data: db.prepare("SELECT * FROM plans WHERE active = 1 ORDER BY sort_order").all().map((p) => ({ ...mapPlan(p), canBuy: canBuy(p) })), leadRules: definition ? { definition, delivery, unused, reportDays } : null });
});

// Which package fits, by the rules in the admin settings. Nothing is saved.
router.get("/india/recommend", (req, res) => {
  const q = req.query;
  const r = recommend({ audience: String(q.audience || ""), urgency: String(q.urgency || ""), need: String(q.need || "") });
  res.json({ data: r && { code: r.plan.code, name: r.plan.name, reason: r.reason } });
});

// Tells staff by email. Never blocks or fails the visitor's request.
function tellStaff(subject, lines) {
  const to = db.prepare("SELECT email FROM settings WHERE region = 'India'").get()?.email;
  if (!to) return;
  const text = lines.filter(Boolean).join("\n");
  const esc = (s) => s.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
  Promise.resolve().then(() => sendEmail({ to, subject, text, html: `<p>${esc(text).replace(/\n/g, "<br>")}</p>` })).catch((e) => console.error("Staff email failed:", e.message));
}
const refCode = (req) => {
  const c = String(parseCookies(req).hq_ref || "").slice(0, 20);
  return c && db.prepare("SELECT 1 FROM partner_applications WHERE code = ? AND status = 'approved'").get(c) ? c : "";
};

const CATEGORY = { owner: "Property owner", agent: "Broker or agent", developer: "Builder or developer", partner: "Channel partner" };
const limitForm = rateLimit({ name: "package-form", limit: 8, windowMs: 60 * 60_000 });

router.post("/india/callback", limitForm, (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(201).json({ success: true }); // bots fill the hidden field
  const v = { name: cleanString(b.name, 100), phone: normalizePhone(b.phone), email: normalizeEmail(b.email), city: cleanString(b.city, 80), query: cleanString(b.query, 1000), choice: cleanString(b.choice, 200) };
  const dealer = b.dealer ? dealerBySlug(b.dealer) : null;
  const builder = b.builder ? publicBuilder(b.builder) : null;
  const project = builder && b.project ? builderProjects(builder).find((p) => p.slug === String(b.project)) : null;
  const fields = {};
  if (v.name.length < 2) fields.name = "Enter your name.";
  if (!v.phone) fields.phone = "Enter a 10 digit mobile number.";
  if (!v.email) fields.email = "Enter a valid email address.";
  if (!v.city && !b.builder) fields.city = "Enter your city.";
  if (!dealer && !b.builder && !CATEGORY[b.category]) fields.category = "Choose what describes you.";
  if (b.consent !== true) fields.consent = "Please agree so we can contact you.";
  if (Object.keys(fields).length) return res.status(400).json({ error: "Please fix the highlighted fields.", fields });
  if ((b.dealer && !dealer) || (b.builder && !builder)) return res.status(404).json({ error: "This page is no longer available." });

  const source = builder ? "builder_page" : dealer ? "dealer_page" : `packages_${b.category}`;
  const message = [builder && `Builder: ${builder.name}`, project && `Project: ${project.title}`, !dealer && !builder && CATEGORY[b.category], v.choice, v.query, v.city && `City: ${v.city}`].filter(Boolean).join("\n");
  // Asked again within a day: the same lead gets a note.
  const old = db.prepare("SELECT * FROM leads WHERE phone = ? AND source = ? AND COALESCE(owner_user_id, '') = ? AND COALESCE(builder_id, '') = ? AND deleted_at IS NULL AND created_at > datetime('now','-1 day') LIMIT 1").get(v.phone, source, (builder ? builder.user_id : dealer?.id) || "", builder?.id || "");
  if (old) {
    addActivity(old.id, null, "duplicate", message, { source });
    return res.status(201).json({ success: true, duplicate: true });
  }
  const r = createLead({ name: v.name, email: v.email, phone: v.phone, interest: dealer || builder ? "buying" : "selling", region: "India", message, source });
  if (r.error) return res.status(400).json({ error: r.error });
  addActivity(r.data.id, null, "created", message, { source, consent: true });
  if (builder) {
    // A project listed by another member stays out: the enquiry is for this builder only.
    const ownProject = project && [null, builder.user_id].includes(project.owner_user_id);
    db.prepare("UPDATE leads SET builder_id = ?, property_id = ?, owner_user_id = ?, assigned_to = ? WHERE id = ?").run(builder.id, ownProject ? project.id : null, builder.user_id, builder.user_id, r.data.id);
    if (builder.user_id) notify(builder.user_id, "lead_new", `New enquiry from ${v.name}`, project ? project.title : "From your page", `/leads/${r.data.id}`);
    tellStaff(`Enquiry for ${builder.name}`, [v.name, v.phone, v.email, message, builder.user_id ? "The builder can see it in the dashboard." : "This builder has no account here, so pass the enquiry on."]);
  } else if (dealer) {
    db.prepare("UPDATE leads SET owner_user_id = ?, assigned_to = ? WHERE id = ?").run(dealer.id, dealer.id, r.data.id);
    notify(dealer.id, "lead_new", `New enquiry from ${v.name}`, "From your HomiqueGuide page", `/leads/${r.data.id}`);
  } else {
    db.prepare("UPDATE leads SET partner_ref = ? WHERE id = ?").run(refCode(req), r.data.id);
    tellStaff(`Callback request: ${CATEGORY[b.category]}`, [v.name, v.phone, v.email, message]);
  }
  res.status(201).json({ success: true });
});

router.post("/india/partner-application", limitForm, loadAccount, (req, res) => {
  if (req.body?.website) return res.status(201).json({ success: true });
  const r = apply(req.body || {}, req.account);
  if (r.fields) return res.status(400).json({ error: "Please fix the highlighted fields.", fields: r.fields });
  if (r.duplicate) return res.status(409).json({ error: "We already have an application with this mobile number or email. Our team will contact you." });
  tellStaff("New channel partner application", [cleanString(req.body.name, 100), cleanString(req.body.city, 80), "Open Admin > Partner programme to review it."]);
  res.status(201).json({ success: true });
});

// ------------------------------------------------ broker pages

function dealerBySlug(slug) {
  const u = db.prepare("SELECT u.id, u.name, p.company_name, p.city, p.state, p.avatar_url, p.verified_at, p.page_slug FROM user_profiles p JOIN users u ON u.id = p.user_id WHERE p.page_slug = ? AND p.page_on = 1 AND u.status = 'active' AND u.deleted_at IS NULL").get(String(slug || "").slice(0, 60));
  return u && hasEntitlement(u.id, "landing_page") ? u : null;
}
router.get("/india/dealers/:slug", (req, res) => {
  const u = dealerBySlug(req.params.slug);
  if (!u) return res.status(404).json({ error: "Page not found." });
  const rows = db.prepare("SELECT * FROM properties WHERE region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL AND (owner_user_id = @u OR created_by = @u) ORDER BY updated_at DESC LIMIT 60").all({ u: u.id });
  res.json({ data: { slug: u.page_slug, name: u.company_name || u.name, person: u.company_name ? u.name : "", city: u.city || "", state: u.state || "", photoUrl: u.avatar_url || "", verified: Boolean(u.verified_at), listings: mapProperties(rows) } });
});

// ------------------------------------------------ builder pages

router.get("/india/builders", (_req, res) => res.json({ data: db.prepare("SELECT * FROM builders WHERE active = 1 ORDER BY name COLLATE NOCASE").all().map((b) => {
  const { slug, name, logoUrl, tagline, city, updatedAt } = mapBuilder(b);
  return { slug, name, logoUrl, tagline, city, updatedAt, projects: builderProjects(b).length };
}) }));
router.get("/india/builders/:slug", (req, res) => {
  const b = publicBuilder(req.params.slug);
  if (!b) return res.status(404).json({ error: "Page not found." });
  res.json({ data: { ...mapBuilder(b), projects: mapProperties(builderProjects(b)) } });
});

const limitCard = rateLimit({ name: "builder-qr", limit: 200, windowMs: 60 * 60_000 });
router.get("/india/builders/:slug/:file(qr.png|qr.pdf|qr-code.png)", limitCard, async (req, res) => {
  const b = publicBuilder(req.params.slug);
  if (!b) return res.status(404).json({ error: "Page not found." });
  const kind = { "qr.png": "png", "qr.pdf": "pdf", "qr-code.png": "code" }[req.params.file];
  const file = await qrCard(b, kind);
  res.set({ "Content-Type": kind === "pdf" ? "application/pdf" : "image/png", "Cache-Control": "public, max-age=300", "Cross-Origin-Resource-Policy": "cross-origin" });
  if (req.query.download) res.attachment(`${b.slug}-${kind === "code" ? "qr-code.png" : `qr-card.${kind}`}`);
  res.send(file);
});

// ------------------------------------------------ payment webhooks

router.post("/payments/:provider/webhook", (req, res) => {
  if (!handleEvent(req.params.provider, req.rawBody, req.headers)) return res.sendStatus(400);
  res.json({ ok: true });
});

export default router;
