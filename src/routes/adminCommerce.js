// Admin: packages, orders, refunds, package leads, promotions, coupons,
// partners and sales figures. Mounted at /api/admin. Every change is audited.
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { notify } from "../lib/notify.js";
import { getConfig } from "../lib/config.js";
import { AUDIENCES, activate, getPlan, leadsDelivered, mapPlan, refreshFeatured, setPromotion } from "../lib/plans.js";
import { OrderError, getOrder, mapOrder, refundOrder, salesBlockers, settleUpi } from "../lib/commerce.js";
import { PROVIDERS } from "../lib/payments.js";
import { invoicePdf } from "../lib/invoicePdf.js";
import { addActivity } from "../lib/leads.js";
import { givePartnerRole, newPartnerCode } from "../lib/partners.js";
import { DASH } from "../lib/whatsapp.js";
import { sendEmail } from "../services/email.js";

const router = Router();
router.use(requireAuth);
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const bad = (res, error, status = 400) => res.status(status).json({ error });
const int = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
const paise = (v) => Math.round(Number(v) * 100);

// ------------------------------------------------ packages

// The last price, days and show/hide changes, newest first.
const planHistory = db.prepare(`SELECT a.meta, a.created_at AS at, u.name AS by FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
  WHERE a.action = 'plan.saved' AND a.entity_id = ? ORDER BY a.id DESC LIMIT 30`);
const planState = (p) => ({ price: p.price_paise === null ? null : p.price_paise / 100, days: p.duration_days, active: Boolean(p.active) });
const changesOf = (code) => planHistory.all(code).map((r) => ({ at: r.at, by: r.by || "", ...JSON.parse(r.meta) }))
  .filter((c) => c.before && c.after && JSON.stringify(c.before) !== JSON.stringify(c.after)).slice(0, 10).map(({ at, by, before, after }) => ({ at, by, before, after }));
router.get("/plans", (_req, res) => res.json({
  data: db.prepare("SELECT * FROM plans ORDER BY sort_order").all().map((p) => ({ ...mapPlan(p), blockers: p.price_paise > 0 ? salesBlockers(p) : [], history: changesOf(p.code) })),
  providers: Object.keys(PROVIDERS).map((k) => ({ key: k, ready: PROVIDERS[k].ready() })),
}));
const FLAGS = ["ai_lead_score", "crm_export", "project_qa", "landing_page"];
const PROMOS = ["featured", "badge", "priority", "campaign", "social"];
// Quick change from the list: only price, days and show/hide. Everything else stays.
router.patch("/plans/:code", (req, res) => {
  const before = getPlan(req.params.code);
  if (!before) return bad(res, "Package not found.", 404);
  const b = req.body || {};
  const price = b.price === undefined ? before.price_paise : b.price === null || b.price === "" ? null : paise(b.price);
  const days = b.durationDays === undefined ? before.duration_days : Number(b.durationDays);
  if (price !== null && !(price >= 0 && price <= 1e9)) return bad(res, "Enter a valid price, or leave it empty for “On request”.");
  if (!Number.isInteger(days) || days < 1 || days > 730) return bad(res, "Duration must be 1 to 730 days.");
  if (b.active !== undefined && typeof b.active !== "boolean") return bad(res, "Choose show or hide.");
  // A zero by mistake would give a paid package away.
  if (price === 0 && before.price_paise !== 0) return bad(res, "₹0 would make this package free. Use a price above 0, or leave it empty for “On request”.");
  db.prepare("UPDATE plans SET price_paise = ?, duration_days = ?, active = ? WHERE code = ?").run(price, days, b.active === undefined ? before.active : b.active ? 1 : 0, before.code);
  audit(req, "plan.saved", { entity: "plan", entityId: before.code, meta: { before: planState(before), after: planState(getPlan(before.code)) } });
  res.json({ data: mapPlan(getPlan(before.code)) });
});
router.put("/plans/:code", (req, res) => {
  const b = req.body || {};
  const code = req.params.code;
  if (!/^[a-z0-9_]{3,40}$/.test(code)) return bad(res, "Code: small letters, numbers and _ only.");
  const price = b.price === null || b.price === "" || b.price === undefined ? null : Number(b.price);
  const days = Number(b.durationDays);
  const name = clip(b.name, 60);
  const gst = b.gstRate === undefined || b.gstRate === "" ? 18 : Number(b.gstRate);
  if (!name || !AUDIENCES.includes(b.audience)) return bad(res, "Enter a name and who it is for (owner, agent, developer or partner).");
  if (price !== null && !(price >= 0 && price <= 1e7)) return bad(res, "Enter a valid price, or leave it empty for “Contact us”.");
  if (!Number.isInteger(days) || days < 1 || days > 730) return bad(res, "Duration must be 1 to 730 days.");
  if (!(gst >= 0 && gst <= 28)) return bad(res, "GST must be 0 to 28 percent.");
  const min = int(b.leadMin, 10000) || null;
  const max = int(b.leadMax, 10000) || null;
  if (max && (!min || max < min)) return bad(res, "The highest lead number must be above the lowest one.");
  const en = b.entitlements || {};
  const promotions = PROMOS.filter((k) => (en.promotions || []).includes(k));
  const e = { ...(int(en.featured_count, 500) ? { featured_count: int(en.featured_count, 500) } : {}), ...(int(en.target_visits, 500) ? { target_visits: int(en.target_visits, 500) } : {}), ...(promotions.length ? { promotions } : {}), ...Object.fromEntries(FLAGS.filter((k) => en[k]).map((k) => [k, true])) };
  const features = (Array.isArray(b.features) ? b.features : []).map((x) => clip(x, 120)).filter(Boolean).slice(0, 25);
  const before = getPlan(code);
  db.prepare(
    `INSERT INTO plans (code, audience, name, description, price_paise, gst_rate, gst_inclusive, duration_days, lead_min, lead_max, features, entitlements, refund_policy, popular, active, sort_order)
       VALUES (@code, @audience, @name, @description, @price, @gst, @inclusive, @days, @min, @max, @features, @e, @refund, @popular, @active, @sort)
     ON CONFLICT(code) DO UPDATE SET audience=@audience, name=@name, description=@description, price_paise=@price, gst_rate=@gst, gst_inclusive=@inclusive, duration_days=@days, lead_min=@min, lead_max=@max,
       features=@features, entitlements=@e, refund_policy=@refund, popular=@popular, active=@active, sort_order=@sort`
  ).run({ code, audience: b.audience, name, description: clip(b.description, 300), price: price === null ? null : paise(price), gst, inclusive: b.gstInclusive === false ? 0 : 1, days, min, max, features: JSON.stringify(features), e: JSON.stringify(e), refund: clip(b.refundPolicy, 1000), popular: b.popular ? 1 : 0, active: b.active === false ? 0 : 1, sort: int(b.sortOrder, 999) });
  audit(req, "plan.saved", { entity: "plan", entityId: code, meta: { before: before ? planState(before) : null, after: planState(getPlan(code)) } });
  res.json({ data: mapPlan(getPlan(code)) });
});

// ------------------------------------------------ orders and refunds

router.get("/orders", (req, res) => {
  const where = [];
  const params = {};
  if (req.query.status === "attention") where.push("(o.status = 'checking' OR (o.problem <> '' AND o.status IN ('paid','partially_refunded','refunded')))");
  else if (req.query.status) { where.push("o.status = @status"); params.status = clip(req.query.status, 30); }
  if (req.query.q) { where.push("(o.number LIKE @q OR u.name LIKE @q OR u.email LIKE @q OR u.phone LIKE @q OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.provider_payment_id LIKE @q))"); params.q = `%${clip(req.query.q, 60).replace(/[%_]/g, "")}%`; }
  const rows = db.prepare(`SELECT o.*, u.name AS user_name FROM orders o JOIN users u ON u.id = o.user_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY o.status = 'checking' DESC, o.created_at DESC LIMIT 300`).all(params);
  res.json({ data: rows.map((o) => ({
    ...mapOrder(o), problem: o.problem, userName: o.user_name, providerOrderId: o.provider_order_id,
    payments: db.prepare("SELECT provider_payment_id AS ref, method, amount_paise / 100.0 AS amount, status, note, created_at AS createdAt FROM payments WHERE order_id = ? ORDER BY created_at").all(o.id),
    refunds: db.prepare("SELECT amount_paise / 100.0 AS amount, status, reason, provider_refund_id AS ref, created_at AS createdAt FROM refunds WHERE order_id = ? ORDER BY created_at").all(o.id),
  })) });
});
router.post("/orders/:id", async (req, res, next) => {
  const o = getOrder(req.params.id);
  if (!o) return bad(res, "Order not found.", 404);
  const note = clip(req.body?.note, 300);
  const action = req.body?.action;
  try {
    if (action === "approve" || action === "reject") settleUpi(o, action === "approve", note);
    else if (action === "refund") await refundOrder(o, { amountPaise: paise(req.body?.amount), reason: note, reference: clip(req.body?.reference, 40), actorId: req.user.id });
    else if (action === "clear_problem") db.prepare("UPDATE orders SET problem = '' WHERE id = ?").run(o.id);
    else return bad(res, "Unknown action.");
  } catch (e) {
    return e instanceof OrderError ? bad(res, e.message, e.status) : next(e);
  }
  audit(req, `order.${action}`, { entity: "order", entityId: o.id, meta: { note, amount: req.body?.amount, reference: clip(req.body?.reference, 40) } });
  res.json({ data: mapOrder(getOrder(o.id)) });
});
router.get("/orders/:id/invoice.pdf", (req, res) => {
  const inv = db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(req.params.id);
  if (!inv) return bad(res, "Receipt not found.", 404);
  res.set({ "Content-Type": "application/pdf", "Cache-Control": "private, no-store" });
  invoicePdf(inv).pipe(res);
});

// ------------------------------------------------ running packages and their leads

router.get("/subscriptions", (_req, res) => {
  const rows = db.prepare(`SELECT s.*, l.name AS plan, l.audience, u.name AS user_name, u.email AS user_email, u.phone AS user_phone, p.title AS property_title FROM subscriptions s JOIN plans l ON l.code = s.plan_code JOIN users u ON u.id = s.user_id LEFT JOIN properties p ON p.id = s.property_id
    ORDER BY s.status IN ('pending','refund_due') DESC, s.status = 'active' DESC, s.created_at DESC LIMIT 300`).all();
  res.json({ data: rows.map((s) => ({ ...s, delivered: s.lead_min ? leadsDelivered(s.id) : 0, features: JSON.parse(getPlan(s.plan_code).features) })) });
});
// Rows from before orders existed, and packages with a visit target.
router.post("/subscriptions/:id", (req, res) => {
  const s = db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(req.params.id);
  const action = req.body?.action;
  const note = clip(req.body?.note, 300);
  if (!s) return bad(res, "Package not found.", 404);
  if (action === "approve" && s.status === "pending") activate(s, getPlan(s.plan_code));
  else if (action === "reject" && s.status === "pending") {
    if (note.length < 5) return bad(res, "Write a reason.");
    db.prepare("UPDATE subscriptions SET status = 'rejected', note = ? WHERE id = ?").run(note, s.id);
    notify(s.user_id, "package", "Payment could not be confirmed", note, "/packages");
  } else if (action === "refunded" && s.status === "refund_due" && !s.order_id) {
    db.prepare("UPDATE subscriptions SET status = 'refunded', note = ? WHERE id = ?").run(note || s.note, s.id);
    notify(s.user_id, "package", "Refund sent", note, "/packages");
  } else return bad(res, s.order_id && action === "refunded" ? "Send this refund from the order." : "This action does not fit the current status.", 409);
  audit(req, `package.${action}`, { entity: "subscription", entityId: s.id, meta: { note } });
  res.json({ success: true });
});

// Leads that may be handed to a package: ours (not a member's own listing), with
// a phone number, not given to anyone yet.
const FREE_LEAD = "l.region = 'India' AND l.deleted_at IS NULL AND l.phone <> '' AND l.status NOT IN ('Lost','Closed') AND l.owner_user_id IS NULL AND l.organization_id IS NULL AND l.project_id IS NULL AND l.assigned_to IS NULL AND l.builder_id IS NULL AND l.source NOT LIKE 'packages_%' AND l.source <> 'dealers'";
router.get("/subscriptions/:id/leads", (req, res) => {
  const s = db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(req.params.id);
  if (!s) return bad(res, "Package not found.", 404);
  res.json({ data: {
    given: db.prepare("SELECT a.status, a.reason, a.created_at AS createdAt, l.id, l.name, l.phone FROM lead_allocations a JOIN leads l ON l.id = a.lead_id WHERE a.subscription_id = ? ORDER BY a.created_at DESC").all(s.id),
    free: db.prepare(`SELECT l.id, l.name, l.phone, l.interest, l.message, l.source, l.created_at AS createdAt FROM leads l WHERE ${FREE_LEAD} ORDER BY l.created_at DESC LIMIT 200`).all(),
  } });
});
router.post("/subscriptions/:id/leads", (req, res) => {
  const s = db.prepare("SELECT s.*, l.name FROM subscriptions s JOIN plans l ON l.code = s.plan_code WHERE s.id = ?").get(req.params.id);
  if (!s || !s.lead_min) return bad(res, "This package has no leads.", 404);
  // After the end date only the leads still missing from the promised minimum may be given.
  const running = s.status === "active" && s.ends_at > new Date().toISOString();
  const cap = running ? s.lead_max : s.lead_min;
  if (!running && !(["active", "expired"].includes(s.status) && leadsDelivered(s.id) < s.lead_min)) return bad(res, "This package is not running.", 409);
  // Contact details may go to a broker only when the person said yes to that.
  if (req.body?.consent !== true) return bad(res, "Confirm that these people agreed to be contacted by a partner broker.");
  const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))].slice(0, 200);
  const { duplicateDays } = getConfig("lead_rules");
  const skipped = [];
  let done = 0;
  db.transaction(() => {
    for (const id of ids) {
      const l = db.prepare(`SELECT l.* FROM leads l WHERE l.id = ? AND ${FREE_LEAD}`).get(id);
      const again = l && db.prepare("SELECT 1 FROM lead_allocations a JOIN leads x ON x.id = a.lead_id WHERE a.user_id = ? AND x.phone = ? AND a.status <> 'replaced' AND a.created_at > datetime('now', ?)").get(s.user_id, l.phone, `-${duplicateDays} days`);
      if (!l || again || db.prepare("SELECT 1 FROM lead_allocations WHERE lead_id = ?").get(id)) { skipped.push({ id, reason: !l ? "Not available" : again ? "This person was already given to this broker" : "Already given" }); continue; }
      if (cap && leadsDelivered(s.id) >= cap) { skipped.push({ id, reason: "The package is full" }); continue; }
      db.prepare("INSERT INTO lead_allocations (lead_id, subscription_id, user_id, delivered_by) VALUES (?, ?, ?, ?)").run(id, s.id, s.user_id, req.user.id);
      db.prepare("UPDATE leads SET assigned_to = ? WHERE id = ?").run(s.user_id, id);
      addActivity(id, req.user.id, "assign", `Given with the ${s.name} package`, { subscription: s.id });
      done += 1;
    }
  })();
  if (done) notify(s.user_id, "lead_assigned", done === 1 ? "New package lead" : `${done} new package leads`, `${s.name} package`, "/leads");
  audit(req, "package_leads.given", { entity: "subscription", entityId: s.id, meta: { done, consentConfirmed: true } });
  res.json({ data: { done, skipped } });
});
router.get("/lead-disputes", (_req, res) => res.json({ data: db.prepare("SELECT a.*, l.name, l.phone, u.name AS broker, p.name AS plan FROM lead_allocations a JOIN leads l ON l.id = a.lead_id JOIN users u ON u.id = a.user_id JOIN subscriptions s ON s.id = a.subscription_id JOIN plans p ON p.code = s.plan_code WHERE a.status = 'disputed' ORDER BY a.created_at").all() }));
router.post("/lead-disputes/:leadId", (req, res) => {
  const a = db.prepare("SELECT * FROM lead_allocations WHERE lead_id = ? AND status = 'disputed'").get(req.params.leadId);
  if (!a) return bad(res, "Report not found.", 404);
  const ok = req.body?.accept === true; // the lead was bad: it no longer counts
  db.prepare("UPDATE lead_allocations SET status = ?, settled_at = datetime('now') WHERE lead_id = ?").run(ok ? "replaced" : "delivered", a.lead_id);
  notify(a.user_id, "package", ok ? "A reported lead will be replaced" : "We checked the lead you reported", ok ? "It no longer counts in your package." : clip(req.body?.note, 300) || "It fits the lead rules and stays in your package.", `/leads/${a.lead_id}`);
  audit(req, ok ? "package_lead.replaced" : "package_lead.kept", { entity: "lead", entityId: a.lead_id });
  res.json({ success: true });
});

// ------------------------------------------------ promotions

router.get("/promotions", (_req, res) => res.json({ data: db.prepare("SELECT m.*, p.title, p.slug, u.name AS user_name FROM promotions m JOIN properties p ON p.id = m.property_id JOIN users u ON u.id = m.user_id ORDER BY m.status IN ('pending','active','paused') DESC, m.created_at DESC LIMIT 300").all().map((m) => ({ ...m, events: db.prepare("SELECT status, note, created_at AS createdAt FROM promotion_events WHERE promotion_id = ? ORDER BY id").all(m.id) })) }));
router.post("/promotions/:id", (req, res) => {
  const m = db.prepare("SELECT * FROM promotions WHERE id = ?").get(req.params.id);
  const to = req.body?.status;
  const note = clip(req.body?.note, 500);
  if (!m) return bad(res, "Promotion not found.", 404);
  if (to === "note") { // what was done for a campaign, with the link or result
    if (!note) return bad(res, "Write what was done.");
    db.prepare("INSERT INTO promotion_events (promotion_id, actor_id, status, note) VALUES (?, ?, ?, ?)").run(m.id, req.user.id, m.status, note);
  } else {
    const allowed = { active: ["paused", "completed", "cancelled"], paused: ["active", "cancelled"] }[m.status] || [];
    if (!allowed.includes(to)) return bad(res, "This change does not fit the current status.", 409);
    if (to === "active" && m.ends_at <= new Date().toISOString()) return bad(res, "This promotion has ended.", 409);
    setPromotion(m.id, to, note, req.user.id);
    refreshFeatured(m.property_id);
  }
  audit(req, `promotion.${to}`, { entity: "promotion", entityId: m.id, meta: { note } });
  res.json({ success: true });
});

// ------------------------------------------------ coupons

const mapCoupon = (c) => ({ code: c.code, kind: c.kind, value: c.kind === "flat" ? c.value / 100 : c.value, planCodes: JSON.parse(c.plan_codes), maxUses: c.max_uses, perUser: c.per_user, endsAt: c.ends_at, active: Boolean(c.active), used: db.prepare("SELECT COUNT(*) n FROM orders WHERE coupon_code = ? COLLATE NOCASE AND paid_at IS NOT NULL").get(c.code).n });
router.get("/coupons", (_req, res) => res.json({ data: db.prepare("SELECT * FROM coupons ORDER BY created_at DESC").all().map(mapCoupon) }));
router.put("/coupons/:code", (req, res) => {
  const b = req.body || {};
  const code = clip(req.params.code, 20).toUpperCase();
  const value = Number(b.value);
  if (!/^[A-Z0-9]{3,20}$/.test(code)) return bad(res, "Coupon code: 3 to 20 letters and numbers.");
  if (!["percent", "flat"].includes(b.kind) || !(value > 0) || (b.kind === "percent" && !(Number.isInteger(value) && value <= 100))) return bad(res, "Enter a percent from 1 to 100, or an amount in rupees.");
  const ends = b.endsAt ? Date.parse(b.endsAt) : null;
  if (b.endsAt && !Number.isFinite(ends)) return bad(res, "The end date is not valid.");
  const plans = (Array.isArray(b.planCodes) ? b.planCodes : []).filter((c) => getPlan(c));
  db.prepare(`INSERT INTO coupons (code, kind, value, plan_codes, max_uses, per_user, ends_at, active) VALUES (@code, @kind, @value, @plans, @max, @per, @ends, @active)
    ON CONFLICT(code) DO UPDATE SET kind=@kind, value=@value, plan_codes=@plans, max_uses=@max, per_user=@per, ends_at=@ends, active=@active`)
    .run({ code, kind: b.kind, value: b.kind === "flat" ? paise(value) : value, plans: JSON.stringify(plans), max: int(b.maxUses, 100000) || null, per: int(b.perUser, 100) || 1, ends: ends ? new Date(ends).toISOString() : null, active: b.active === false ? 0 : 1 });
  audit(req, "coupon.saved", { entity: "coupon", entityId: code, meta: { kind: b.kind, value } });
  res.json({ data: mapCoupon(db.prepare("SELECT * FROM coupons WHERE code = ?").get(code)) });
});

// ------------------------------------------------ partner programme

router.get("/partners", (_req, res) => res.json({ data: db.prepare("SELECT a.*, (SELECT COUNT(*) FROM leads l WHERE l.partner_ref = a.code AND a.code IS NOT NULL) AS referrals, (SELECT COUNT(*) FROM orders o WHERE o.partner_id = a.id AND o.paid_at IS NOT NULL) AS sales FROM partner_applications a ORDER BY a.status IN ('submitted','under_review') DESC, a.created_at DESC LIMIT 300").all() }));
router.post("/partners/:id", (req, res) => {
  const a = db.prepare("SELECT * FROM partner_applications WHERE id = ?").get(req.params.id);
  if (!a) return bad(res, "Application not found.", 404);
  const b = req.body || {};
  const to = b.status || a.status;
  const note = clip(b.note, 500);
  const allowed = { submitted: ["under_review", "approved", "rejected"], under_review: ["approved", "rejected"], approved: ["suspended"], suspended: ["approved"], rejected: ["under_review"] };
  if (to !== a.status && !allowed[a.status].includes(to)) return bad(res, "This change does not fit the current status.", 409);
  if (["rejected", "suspended"].includes(to) && to !== a.status && note.length < 5) return bad(res, "Write a reason.");
  const pct = b.commissionPct === undefined ? a.commission_pct : b.commissionPct === null || b.commissionPct === "" ? null : Number(b.commissionPct);
  if (pct !== null && !(pct >= 0 && pct <= 50)) return bad(res, "Commission must be 0 to 50 percent.");
  const code = a.code || (to === "approved" ? newPartnerCode() : null);
  db.prepare("UPDATE partner_applications SET status = ?, note = ?, commission_pct = ?, code = ?, reviewed_by = ?, updated_at = datetime('now') WHERE id = ?").run(to, note || a.note, pct, code, req.user.id, a.id);
  if (to !== a.status) {
    const title = { approved: "You are now a HomiqueGuide partner", rejected: "Your partner application was not approved", suspended: "Your partner access is paused", under_review: "Your partner application is under review" }[to];
    if (to === "approved" && a.user_id) givePartnerRole(a.user_id);
    if (a.user_id) notify(a.user_id, "partner", title, note, "/partner-programme");
    else {
      const text = `Hi ${a.name},\n\n${title}.${note ? `\n${note}` : ""}\n\nSign in or create an account with this email address to see your partner page: ${DASH()}/partner-programme`;
      sendEmail({ to: a.email, subject: `${title} | HomiqueGuide`, text }).catch((e) => console.error("Partner email failed:", e.message));
    }
  }
  audit(req, `partner.${to}`, { entity: "partner", entityId: a.id, meta: { note, commissionPct: pct, before: a.commission_pct } });
  res.json({ success: true });
});
router.get("/partner-commissions", (_req, res) => res.json({ data: db.prepare("SELECT c.*, a.name, a.phone, o.number FROM partner_commissions c JOIN partner_applications a ON a.id = c.application_id JOIN orders o ON o.id = c.order_id ORDER BY c.status = 'pending' DESC, c.status = 'approved' DESC, c.created_at DESC LIMIT 300").all() }));
router.post("/partner-commissions/:id", (req, res) => {
  const c = db.prepare("SELECT c.*, a.user_id FROM partner_commissions c JOIN partner_applications a ON a.id = c.application_id WHERE c.id = ?").get(req.params.id);
  const to = req.body?.status;
  const reference = clip(req.body?.reference, 60);
  if (!c) return bad(res, "Commission not found.", 404);
  if (!({ pending: ["approved", "cancelled"], approved: ["paid", "cancelled"] }[c.status] || []).includes(to)) return bad(res, "This change does not fit the current status.", 409);
  if (to === "paid" && reference.length < 6) return bad(res, "Enter the bank reference of the payout.");
  db.prepare("UPDATE partner_commissions SET status = ?, reference = ?, updated_at = datetime('now') WHERE id = ?").run(to, reference, c.id);
  if (c.user_id) notify(c.user_id, "partner", `Commission ${to}`, `₹${(c.amount_paise / 100).toLocaleString("en-IN")}`, "/partner-programme");
  audit(req, `partner_commission.${to}`, { entity: "commission", entityId: c.id, meta: { reference } });
  res.json({ success: true });
});

// ------------------------------------------------ figures

router.get("/sales", (req, res) => {
  const days = Math.min(730, Math.max(1, int(req.query.days, 730) || 30));
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const sql = since.slice(0, 19).replace("T", " ");
  const PAID = "o.paid_at >= @since";
  const one = (q) => db.prepare(q).get({ since, sql });
  const all = (q) => db.prepare(q).all({ since, sql });
  const t = one(`SELECT COUNT(*) orders, IFNULL(SUM(total_paise),0) / 100.0 gross, IFNULL(SUM(tax_paise),0) / 100.0 tax, IFNULL(SUM(discount_paise),0) / 100.0 discounts FROM orders o WHERE ${PAID} AND @sql IS NOT NULL`);
  const refunds = one("SELECT IFNULL(SUM(amount_paise),0) / 100.0 n FROM refunds WHERE status <> 'failed' AND created_at >= @sql AND @since IS NOT NULL").n;
  const count = (q) => one(`${q} AND @since IS NOT NULL AND @sql IS NOT NULL`).n;
  res.json({ data: {
    days, ...t, refunds, net: t.gross - t.tax - refunds,
    byPlan: all(`SELECT l.name, l.audience, COUNT(*) orders, SUM(o.total_paise) / 100.0 gross FROM orders o JOIN plans l ON l.code = o.plan_code WHERE ${PAID} AND @sql IS NOT NULL GROUP BY o.plan_code ORDER BY gross DESC`),
    funnel: [
      ["Package suggestions shown", count("SELECT COUNT(*) n FROM package_recommendations WHERE created_at >= @sql")],
      ["Suggestions chosen", count("SELECT COUNT(*) n FROM package_recommendations WHERE result = 'chosen' AND created_at >= @sql")],
      ["Checkout started", count("SELECT COUNT(*) n FROM orders WHERE created_at >= @sql")],
      ["Orders paid", t.orders],
      ["Failed payments", count("SELECT COUNT(*) n FROM payments WHERE status IN ('failed','rejected') AND created_at >= @sql")],
    ],
    leadsBySource: all("SELECT CASE WHEN source = '' THEN 'contact' ELSE source END source, COUNT(*) n FROM leads WHERE region = 'India' AND deleted_at IS NULL AND created_at >= @sql AND @since IS NOT NULL GROUP BY 1 ORDER BY n DESC"),
    promotedLeads: count("SELECT COUNT(*) n FROM leads l WHERE l.created_at >= @sql AND EXISTS (SELECT 1 FROM promotions m WHERE m.property_id = l.property_id AND m.starts_at IS NOT NULL AND datetime(m.starts_at) <= l.created_at AND datetime(m.ends_at) >= l.created_at)"),
  } });
});

export default router;
