// Dashboard: packages, checkout, orders, receipts, the package suggestion
// after a listing, package leads, the broker page and the partner programme.
import { Router } from "express";
import { nanoid } from "nanoid";
import db from "../../db.js";
import { audit, rateLimit } from "../../lib/security.js";
import { findPropertyFor, canEditProperty, findLeadFor } from "../../lib/access.js";
import { audiencesOf, featuredAllowance, featuredUsed, getPlan, hasEntitlement, leadsDelivered, mapPlan, needsProperty, visitsDone } from "../../lib/plans.js";
import { OrderError, canBuy, createOrder, getOrder, mapOrder, quote, readBilling, settle, submitUtr } from "../../lib/commerce.js";
import { PROVIDERS, PaymentError, readyProviders } from "../../lib/payments.js";
import { recommendFor } from "../../lib/recommend.js";
import { invoicePdf } from "../../lib/invoicePdf.js";
import { getConfig } from "../../lib/config.js";
import { openedPackage } from "../../lib/waCampaign.js";
import { placeSlug } from "../../lib/geo.js";
import { applicationFor, mapApplication } from "../../lib/partners.js";
import { fail, notFound, str } from "./helpers.js";

const router = Router();
// Order problems become a normal answer; anything else goes to the error handler.
const safe = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof OrderError) fail(res, e.status, e.message, e.fields ? { fields: e.fields } : {});
    else if (e instanceof PaymentError) fail(res, 400, e.message);
    else next(e);
  }
};
const editable = (req, id) => {
  const p = findPropertyFor(req.account.id, id);
  return p && canEditProperty(req.account.id, p) ? p : null;
};

// ------------------------------------------------ packages

const sellerOnly = (req, res, next) => {
  req.audiences = audiencesOf(req.account.id);
  return req.audiences.length ? next() : notFound(res, "Page");
};
router.get("/packages", sellerOnly, (req, res) => {
  const me = req.account.id;
  const plans = db.prepare("SELECT * FROM plans WHERE active = 1 ORDER BY sort_order").all().filter((p) => req.audiences.includes(p.audience)).map((p) => ({ ...mapPlan(p), canBuy: canBuy(p) }));
  const subs = db.prepare("SELECT s.*, l.name, p.title FROM subscriptions s JOIN plans l ON l.code = s.plan_code LEFT JOIN properties p ON p.id = s.property_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 50").all(me).map((s) => ({
    id: s.id, planCode: s.plan_code, name: s.name, status: s.status, amount: s.amount, startsAt: s.starts_at, endsAt: s.ends_at, days: s.days, note: s.note, orderId: s.order_id, propertyId: s.property_id, propertyTitle: s.title || "",
    target: JSON.parse(s.entitlements).target_visits || null, visits: s.starts_at ? visitsDone(s) : 0,
    leads: s.lead_min ? { min: s.lead_min, max: s.lead_max, delivered: leadsDelivered(s.id) } : null,
    promotions: db.prepare("SELECT type, status FROM promotions WHERE subscription_id = ?").all(s.id),
  }));
  const profile = db.prepare("SELECT page_slug, page_on FROM user_profiles WHERE user_id = ?").get(me);
  res.json({ data: { plans, subscriptions: subs, featured: { allowed: featuredAllowance(me), used: featuredUsed(me) }, page: hasEntitlement(me, "landing_page") ? { slug: profile?.page_slug || "", on: Boolean(profile?.page_on) } : null, leadRules: getConfig("lead_rules") } });
});
// Opened checkout (or "Contact us"). Not finished within an hour: one WhatsApp reminder.
router.post("/packages/:code/open", (req, res) => {
  const p = getPlan(req.params.code);
  if (!p?.active) return notFound(res, "Package");
  openedPackage(req.account.id, p.code);
  res.json({ success: true });
});

// The broker's own page: homiqueguide.com/dealers/<slug>
router.put("/landing-page", (req, res) => {
  const me = req.account.id;
  if (!hasEntitlement(me, "landing_page")) return fail(res, 402, "A personal page is part of a broker or builder package.");
  const slug = placeSlug(str(req.body?.slug, 60));
  if (!/^[a-z0-9][a-z0-9-]{2,49}$/.test(slug)) return fail(res, 400, "Use 3 to 50 letters or numbers for the address.", { fields: { slug: "3 to 50 letters or numbers." } });
  if (db.prepare("SELECT 1 FROM user_profiles WHERE (page_slug = @slug OR EXISTS (SELECT 1 FROM json_each(old_page_slugs) WHERE value = @slug)) AND user_id <> @me").get({ slug, me })) return fail(res, 409, "This address is taken.", { fields: { slug: "Already taken." } });
  const was = db.prepare("SELECT page_slug, old_page_slugs FROM user_profiles WHERE user_id = ?").get(me);
  const old = [...new Set([...JSON.parse(was?.old_page_slugs || "[]"), was?.page_slug])].filter((s) => s && s !== slug);
  db.prepare("INSERT INTO user_profiles (user_id, page_slug, page_on) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET page_slug = excluded.page_slug, page_on = excluded.page_on").run(me, slug, req.body?.on === false ? 0 : 1);
  db.prepare("UPDATE user_profiles SET old_page_slugs = ? WHERE user_id = ?").run(JSON.stringify(old), me);
  audit(req, "dealer_page.saved", { entity: "user", entityId: me, meta: { slug } });
  res.json({ data: { slug, on: req.body?.on !== false } });
});

// ------------------------------------------------ checkout

router.get("/checkout", safe(async (req, res) => {
  const plan = getPlan(req.query.plan);
  if (!plan?.active || plan.price_paise === 0) return notFound(res, "Package");
  const me = req.account.id;
  let coupon = "";
  let couponError = "";
  let q;
  try {
    q = plan.price_paise == null ? null : quote(plan, me, req.query.coupon);
    coupon = q?.coupon || "";
  } catch (e) {
    if (!(e instanceof OrderError)) throw e;
    couponError = e.message;
    q = quote(plan, me);
  }
  const last = db.prepare("SELECT billing FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(me);
  const profile = db.prepare("SELECT company_name, gst_number, city, state FROM user_profiles WHERE user_id = ?").get(me) || {};
  const running = db.prepare("SELECT property_id, ends_at FROM subscriptions WHERE user_id = ? AND plan_code = ? AND status IN ('active','waiting')").all(me, plan.code);
  res.json({ data: {
    plan: mapPlan(plan), canBuy: canBuy(plan), coupon, couponError,
    quote: q && Object.fromEntries(Object.entries(q).map(([k, v]) => [k, ["list", "discount", "base", "tax", "total"].includes(k) ? v / 100 : v])),
    providers: readyProviders().map((k) => ({ key: k, label: PROVIDERS[k].label })),
    leadRules: plan.lead_min ? getConfig("lead_rules") : null,
    properties: needsProperty(plan) ? db.prepare("SELECT id, title, city, status, moderation_status AS review FROM properties WHERE (owner_user_id = @me OR (created_by = @me AND organization_id IS NOT NULL)) AND region = 'India' AND deleted_at IS NULL AND status <> 'Sold' AND moderation_status <> 'rejected' ORDER BY updated_at DESC LIMIT 200").all({ me }) : null,
    running: running.map((r) => ({ propertyId: r.property_id, endsAt: r.ends_at })),
    billing: last ? JSON.parse(last.billing) : { name: req.account.name, email: req.account.email, phone: req.account.phone || "", businessName: profile.company_name || "", gstin: profile.gst_number || "", address: "", city: profile.city || "", state: profile.state || "", postalCode: "" },
  } });
}));

const limitOrder = rateLimit({ name: "orders", limit: 20, windowMs: 60 * 60_000, key: (req) => req.account.id });
router.post("/orders", limitOrder, safe(async (req, res) => {
  const plan = getPlan(req.body?.plan);
  if (!plan?.active) return notFound(res, "Package");
  if (!canBuy(plan)) return fail(res, 409, "This package cannot be bought online yet. Please contact us.");
  if (req.body?.accept !== true) return fail(res, 400, "Please accept the terms and the refund policy.", { fields: { accept: "Please accept to continue." } });
  let property = null;
  if (needsProperty(plan)) {
    property = editable(req, req.body?.propertyId);
    if (!property || property.region !== "India" || property.status === "Sold" || property.moderation_status === "rejected") return fail(res, 400, "Choose the property to promote.", { fields: { propertyId: "Choose a property." } });
  }
  const { order, client } = await createOrder(req, { plan, property, billing: readBilling(req.body?.billing, req.account), coupon: req.body?.coupon, provider: String(req.body?.provider || "") });
  res.status(201).json({ data: { order: mapOrder(order), client } });
}));

const loadOrder = (req, res, next) => {
  const o = getOrder(req.params.id);
  if (!o || o.user_id !== req.account.id) return notFound(res, "Order");
  req.order = o;
  next();
};
router.get("/orders", (req, res) => res.json({ data: db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100").all(req.account.id).map(mapOrder) }));
router.get("/orders/:id", loadOrder, (req, res) => {
  const o = req.order;
  const payable = ["created", "failed"].includes(o.status) && PROVIDERS[o.provider]?.ready() && (o.provider === "upi" || o.provider_order_id);
  res.json({ data: { ...mapOrder(o), client: payable ? PROVIDERS[o.provider].client(o) : null, refunds: db.prepare("SELECT amount_paise / 100.0 AS amount, status, reason, created_at AS createdAt FROM refunds WHERE order_id = ? ORDER BY created_at").all(o.id) } });
});
// The browser says it paid: checked with the provider before anything starts.
router.post("/orders/:id/confirm", loadOrder, safe(async (req, res) => {
  const provider = PROVIDERS[req.order.provider];
  if (!provider?.confirm || !provider.ready()) return fail(res, 409, "This order cannot be confirmed here.");
  const result = settle(req.order, await provider.confirm(req.order, req.body));
  res.json({ data: { result, order: mapOrder(getOrder(req.order.id)) } });
}));
router.post("/orders/:id/utr", loadOrder, safe(async (req, res) => {
  submitUtr(req.order, req.body?.utr);
  audit(req, "order.utr_sent", { entity: "order", entityId: req.order.id });
  res.json({ data: mapOrder(getOrder(req.order.id)) });
}));
router.get("/orders/:id/invoice.pdf", loadOrder, (req, res) => {
  const inv = db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(req.order.id);
  if (!inv) return notFound(res, "Receipt");
  res.set({ "Content-Type": "application/pdf", "Cache-Control": "private, no-store", "Content-Disposition": `attachment; filename="${inv.number.replace(/\//g, "-")}.pdf"` });
  invoicePdf(inv).pipe(res);
});

// ------------------------------------------------ suggestion after a listing

router.post("/properties/:id/recommend", (req, res) => {
  const p = editable(req, req.params.id);
  if (!p) return notFound(res, "Listing");
  const pick = (v, list) => (list.includes(v) ? v : undefined);
  const answers = { urgency: pick(req.body?.urgency, ["normal", "more", "urgent"]), need: pick(req.body?.need, ["low", "medium", "high", "elite"]) };
  const r = p.region === "India" ? recommendFor(req.account.id, p, answers, { again: req.body?.again === true }) : null;
  const cover = p.cover_url || db.prepare("SELECT url FROM property_media WHERE property_id = ? AND kind = 'image' ORDER BY sort_order LIMIT 1").get(p.id)?.url || "";
  res.json({ data: r && { ...r, property: { id: p.id, title: p.title, city: p.city, category: p.category, type: p.type, purpose: p.purpose, price: p.price, coverUrl: cover } } });
});
router.post("/properties/:id/recommend/result", (req, res) => {
  const result = String(req.body?.result || "");
  if (!["chosen", "compared", "dismissed"].includes(result)) return fail(res, 400, "Unknown result.");
  db.prepare("UPDATE package_recommendations SET result = ?, updated_at = datetime('now') WHERE user_id = ? AND property_id = ?").run(result, req.account.id, req.params.id);
  res.json({ success: true });
});

// ------------------------------------------------ package leads

router.get("/leads/:id/package", (req, res) => {
  const lead = findLeadFor(req.account.id, req.params.id);
  if (!lead) return notFound(res, "Lead");
  const a = db.prepare("SELECT a.*, l.name FROM lead_allocations a JOIN subscriptions s ON s.id = a.subscription_id JOIN plans l ON l.code = s.plan_code WHERE a.lead_id = ? AND a.user_id = ?").get(lead.id, req.account.id);
  if (!a) return res.json({ data: null });
  const until = Date.parse(`${a.created_at.replace(" ", "T")}Z`) + getConfig("lead_rules").reportDays * 864e5;
  res.json({ data: { package: a.name, status: a.status, reason: a.reason, canReport: a.status === "delivered" && !a.settled_at && Date.now() < until, reportUntil: new Date(until).toISOString() } });
});
router.post("/leads/:id/report", (req, res) => {
  const a = db.prepare("SELECT * FROM lead_allocations WHERE lead_id = ? AND user_id = ?").get(req.params.id, req.account.id);
  if (!a) return notFound(res, "Lead");
  const reason = str(req.body?.reason, 300);
  if (reason.length < 5) return fail(res, 400, "Tell us what is wrong with this lead.", { fields: { reason: "Write a reason." } });
  const until = Date.parse(`${a.created_at.replace(" ", "T")}Z`) + getConfig("lead_rules").reportDays * 864e5;
  if (a.status !== "delivered" || a.settled_at || Date.now() > until) return fail(res, 409, "This lead can no longer be reported.");
  db.prepare("UPDATE lead_allocations SET status = 'disputed', reason = ? WHERE lead_id = ?").run(reason, a.lead_id);
  audit(req, "package_lead.reported", { entity: "lead", entityId: a.lead_id, meta: { reason } });
  res.json({ success: true });
});

// ------------------------------------------------ partner programme

router.get("/partner-programme", (req, res) => {
  const a = applicationFor(req.account);
  if (!a) return res.json({ data: null });
  const rows = db.prepare("SELECT c.*, o.number FROM partner_commissions c JOIN orders o ON o.id = c.order_id WHERE c.application_id = ? ORDER BY c.created_at DESC LIMIT 200").all(a.id);
  const leads = a.code ? db.prepare("SELECT name, interest, stage, created_at FROM leads WHERE partner_ref = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200").all(a.code) : [];
  res.json({ data: {
    ...mapApplication(a),
    // The partner sees progress, not the person's phone or email.
    referrals: leads.map((l) => ({ name: `${l.name.split(" ")[0]} ${(l.name.split(" ")[1] || "").slice(0, 1)}`.trim(), stage: l.stage, createdAt: l.created_at })),
    commissions: rows.map((c) => ({ id: c.id, order: c.number, base: c.base_paise / 100, pct: c.pct, amount: c.amount_paise / 100, status: c.status, reference: c.reference, createdAt: c.created_at })),
  } });
});

export default router;
