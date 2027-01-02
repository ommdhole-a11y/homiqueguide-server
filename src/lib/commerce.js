// Orders: price, payment, package, invoice, refund. The browser never decides
// a price or that something is paid; every path ends in settle() below.
import { nanoid } from "nanoid";
import db from "../db.js";
import { getConfig, GSTIN } from "./config.js";
import { cleanString, normalizeEmail, normalizePhone } from "./validate.js";
import { PROVIDERS, PaymentError, readyProviders } from "./payments.js";
import { addSubscription, audiencesOf, endPromotions, mapPlan, needsProperty, refreshFeatured, startWaiting } from "./plans.js";
import { notify } from "./notify.js";
import { audit } from "./security.js";
import { sendReceipt } from "./receipt.js";

export class OrderError extends Error {
  constructor(message, status = 400, fields) { super(message); this.status = status; this.fields = fields; }
}
const nowIso = () => new Date().toISOString();
export const getOrder = (id) => db.prepare("SELECT * FROM orders WHERE id = ?").get(String(id || ""));

// Everything still missing before this package may be sold. Shown to staff.
export function salesBlockers(plan) {
  const c = getConfig("commerce");
  const l = getConfig("lead_rules");
  const out = [];
  if (!c.salesOpen) out.push("Sales are switched off.");
  if (!plan.active) out.push("The package is hidden.");
  if (plan.price_paise == null) out.push("No price is set.");
  if (!c.sellerName) out.push("The business name for receipts is empty.");
  if (!readyProviders().length) out.push("No payment provider is set up.");
  if (plan.gst_rate > 0 && !c.gstin) out.push("The price has GST but no GSTIN is saved. Add the GSTIN, or set GST to 0.");
  if (!plan.refund_policy) out.push("The refund policy of this package is empty.");
  if (plan.lead_min && !(l.definition && l.delivery && l.unused)) out.push("The lead rules (what counts, how leads arrive, unused leads) are not written.");
  if (/whatsapp/i.test(plan.features) && !c.whatsappAlerts) out.push("The package promises WhatsApp lead alerts. Confirm that your team sends them.");
  return out;
}
export const canBuy = (plan) => plan.price_paise > 0 && !salesBlockers(plan).length;

// ------------------------------------------------ price

function couponFor(code, plan, userId) {
  if (!code) return null;
  const c = db.prepare("SELECT * FROM coupons WHERE code = ?").get(String(code).trim());
  const now = nowIso();
  const plans = c ? JSON.parse(c.plan_codes) : [];
  if (!c || !c.active || (c.starts_at && c.starts_at > now) || (c.ends_at && c.ends_at < now) || (plans.length && !plans.includes(plan.code))) throw new OrderError("This coupon is not valid for this package.", 400, { coupon: "Not valid" });
  const used = (extra, ...a) => db.prepare(`SELECT COUNT(*) n FROM orders WHERE coupon_code = ? COLLATE NOCASE AND status IN ('checking','paid','partially_refunded','refunded') ${extra}`).get(c.code, ...a).n;
  if ((c.max_uses && used("") >= c.max_uses) || used("AND user_id = ?", userId) >= c.per_user) throw new OrderError("This coupon was already used.", 400, { coupon: "Already used" });
  return c;
}
export function quote(plan, userId, couponCode) {
  const coupon = couponFor(couponCode, plan, userId);
  const list = plan.price_paise;
  const discount = !coupon ? 0 : Math.min(list, coupon.kind === "percent" ? Math.round((list * coupon.value) / 100) : coupon.value);
  const after = list - discount;
  const rate = getConfig("commerce").gstin ? plan.gst_rate : 0;
  const base = plan.gst_inclusive ? Math.round((after * 100) / (100 + rate)) : after;
  const tax = plan.gst_inclusive ? after - base : Math.round((after * rate) / 100);
  return { list, discount, base, tax, total: base + tax, gstRate: rate, coupon: coupon?.code || null };
}

// ------------------------------------------------ order

export function readBilling(b = {}, account) {
  const v = {
    name: cleanString(b.name || account.name, 100), email: normalizeEmail(b.email || account.email), phone: normalizePhone(b.phone || account.phone),
    businessName: cleanString(b.businessName, 120), address: cleanString(b.address, 250), city: cleanString(b.city, 80), state: cleanString(b.state, 60),
    postalCode: cleanString(b.postalCode, 6), gstin: cleanString(b.gstin, 15).toUpperCase(), whatsapp: b.whatsapp === true,
  };
  const f = {};
  if (v.name.length < 2) f.name = "Enter your name.";
  if (!v.email) f.email = "Enter a valid email address.";
  if (!v.phone) f.phone = "Enter a valid mobile number.";
  if (v.address.length < 5) f.address = "Enter the billing address.";
  if (!v.city) f.city = "Enter the city.";
  if (!v.state) f.state = "Choose the state.";
  if (!/^[1-9]\d{5}$/.test(v.postalCode)) f.postalCode = "Enter the 6 digit PIN code.";
  if (v.gstin && !GSTIN.test(v.gstin)) f.gstin = "This GSTIN is not valid.";
  if (Object.keys(f).length) throw new OrderError("Please fix the highlighted fields.", 400, f);
  return v;
}

export async function createOrder(req, { plan, property, billing, coupon, provider }) {
  const me = req.account.id;
  if (needsProperty(plan) && !property) throw new OrderError("Choose the property to promote.", 400, { propertyId: "Choose a property." });
  const q = quote(plan, me, coupon);
  const how = q.total === 0 ? "free" : provider;
  if (how !== "free" && !readyProviders().includes(how)) throw new OrderError("Choose a payment method.", 400);
  const rules = plan.lead_min ? getConfig("lead_rules") : null;
  const snapshot = JSON.stringify({ plan: mapPlan(plan), leadRules: rules, gstRate: q.gstRate, propertyTitle: property?.title || "" });
  // Going back and pressing Pay again continues the same order.
  const open = db.prepare(`SELECT * FROM orders WHERE user_id = ? AND plan_code = ? AND property_id IS ? AND provider = ? AND status IN ('created','failed') AND total_paise = ? AND snapshot = ?
    AND coupon_code IS ? AND created_at > datetime('now','-30 minutes') AND (provider = 'upi' OR provider_order_id IS NOT NULL) ORDER BY created_at DESC LIMIT 1`).get(me, plan.code, property?.id || null, how, q.total, snapshot, q.coupon);
  if (open) {
    db.prepare("UPDATE orders SET billing = ?, status = 'created', updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(billing), open.id);
    return { order: getOrder(open.id), client: PROVIDERS[how].client(open) };
  }
  const id = nanoid();
  const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(2, 10).replace(/-/g, "");
  db.prepare(`INSERT INTO orders (id, number, user_id, plan_code, property_id, snapshot, billing, list_paise, discount_paise, base_paise, tax_paise, total_paise, coupon_code, provider)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, `ORD-${day}-${String(next("order")).padStart(5, "0")}`, me, plan.code, property?.id || null, snapshot, JSON.stringify(billing), q.list, q.discount, q.base, q.tax, q.total, q.coupon, how);
  audit(req, "order.created", { entity: "order", entityId: id, meta: { plan: plan.code, total: q.total } });
  if (how === "free") {
    settle(getOrder(id), { id: `free_${id}`, amount: 0, currency: "INR", method: "coupon", status: "captured" });
    return { order: getOrder(id), client: null };
  }
  try {
    const s = await PROVIDERS[how].start(getOrder(id));
    if (s.providerOrderId) db.prepare("UPDATE orders SET provider_order_id = ? WHERE id = ?").run(s.providerOrderId, id);
    return { order: getOrder(id), client: s.client };
  } catch (e) {
    db.prepare("UPDATE orders SET status = 'failed', problem = ? WHERE id = ?").run(String(e.message).slice(0, 300), id);
    console.error("Payment could not start:", e.message);
    throw new OrderError("The payment service is not answering. Nothing was charged. Please try again in a few minutes.", 502);
  }
}

function next(name) {
  return db.prepare("INSERT INTO counters (name, n) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET n = n + 1 RETURNING n").get(name).n;
}

// ------------------------------------------------ payment

// The only place where an order becomes paid. Safe to call any number of times
// for the same payment (browser, webhook and the hourly check all do).
export function settle(order, pay) {
  if (pay.status === "pending") return "pending";
  const result = db.transaction(() => {
    const o = getOrder(order.id);
    const seen = db.prepare("SELECT * FROM payments WHERE provider = ? AND provider_payment_id = ?").get(o.provider, pay.id);
    if (seen && seen.order_id !== o.id) return "other_order";
    if (seen && seen.status !== "failed" && seen.status !== "checking") return seen.status === "captured" ? "paid" : seen.status;
    const save = (status, note = "") => db.prepare(`INSERT INTO payments (id, order_id, provider, provider_payment_id, method, amount_paise, currency, status, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, provider_payment_id) DO UPDATE SET status = excluded.status, note = excluded.note, method = excluded.method`).run(nanoid(), o.id, o.provider, pay.id, pay.method || "", pay.amount, pay.currency, status, note);
    const flag = (problem) => db.prepare("UPDATE orders SET problem = ?, updated_at = datetime('now') WHERE id = ?").run(problem, o.id);
    if (pay.status === "failed") {
      save("failed");
      if (o.status === "created") db.prepare("UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE id = ?").run(o.id);
      return "failed";
    }
    if (pay.amount !== o.total_paise || pay.currency !== o.currency) {
      save("mismatch", `Expected ${o.total_paise} ${o.currency}`);
      flag("The amount received does not match the order. Check and refund.");
      return "mismatch";
    }
    if (["paid", "partially_refunded", "refunded"].includes(o.status)) {
      save("duplicate");
      flag("Paid twice. Refund the second payment at the provider.");
      return "duplicate";
    }
    save("captured");
    db.prepare("UPDATE orders SET status = 'paid', problem = '', paid_at = ?, updated_at = datetime('now') WHERE id = ?").run(nowIso(), o.id);
    const bought = JSON.parse(o.snapshot).plan;
    addSubscription({
      userId: o.user_id, orderId: o.id, propertyId: o.property_id, amountPaise: o.total_paise,
      plan: { code: o.plan_code, duration_days: bought.durationDays, lead_min: bought.leadMin, lead_max: bought.leadMax, entitlements: JSON.stringify(bought.entitlements) },
    });
    if (bought.audience === "agent" && !audiencesOf(o.user_id).includes("agent")) db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'agent')").run(o.user_id);
    issueInvoice(o, pay);
    return "activated";
  })();
  if (result === "activated") {
    audit(null, "order.paid", { actorId: order.user_id, entity: "order", entityId: order.id, meta: { payment: pay.id, amount: pay.amount } });
    startWaiting();
    const o = getOrder(order.id);
    notify(o.user_id, "package", `Payment received: ${JSON.parse(o.snapshot).plan.name}`, `Order ${o.number}. Your receipt is in Billing and in your email.`, `/orders/${o.id}`, { email: false });
    sendReceipt(o).catch((e) => console.error(`Receipt for ${o.number} could not be sent:`, e.message));
    return "paid";
  }
  return result;
}

// The buyer typed a UPI reference: staff check it (settleUpi below).
export function submitUtr(order, value) {
  const utr = cleanString(value, 30).toUpperCase();
  if (order.provider !== "upi" || !["created", "failed"].includes(order.status)) throw new OrderError("This order is not waiting for a payment.", 409);
  if (!/^[A-Z0-9]{10,22}$/.test(utr)) throw new OrderError("Enter the UTR / reference number from your UPI app.", 400, { utr: "10 to 22 letters or numbers." });
  if (db.prepare("SELECT 1 FROM payments WHERE provider = 'upi' AND provider_payment_id = ?").get(utr) || db.prepare("SELECT 1 FROM subscriptions WHERE utr = ?").get(utr)) throw new OrderError("This reference number was already used.", 409, { utr: "Already used." });
  db.transaction(() => {
    db.prepare("INSERT INTO payments (id, order_id, provider, provider_payment_id, method, amount_paise, status) VALUES (?, ?, 'upi', ?, 'upi', ?, 'checking')").run(nanoid(), order.id, utr, order.total_paise);
    db.prepare("UPDATE orders SET status = 'checking', updated_at = datetime('now') WHERE id = ?").run(order.id);
  })();
}
export function settleUpi(order, approve, note) {
  const p = db.prepare("SELECT * FROM payments WHERE order_id = ? AND status = 'checking'").get(order.id);
  if (!p || order.status !== "checking") throw new OrderError("This order is not waiting for a check.", 409);
  if (approve) return settle(order, { id: p.provider_payment_id, amount: p.amount_paise, currency: p.currency, method: "upi", status: "captured" });
  if (note.length < 5) throw new OrderError("Write a reason.");
  db.prepare("UPDATE payments SET status = 'rejected', note = ? WHERE id = ?").run(note, p.id);
  db.prepare("UPDATE orders SET status = 'failed', problem = ?, updated_at = datetime('now') WHERE id = ?").run(note, order.id);
  notify(order.user_id, "package", "Payment could not be confirmed", note, `/orders/${order.id}`);
  return "rejected";
}

// Webhook. Returns false when the signature is wrong.
export function handleEvent(name, raw, headers) {
  const e = PROVIDERS[name]?.event?.(raw, headers);
  if (!e) return false;
  if (db.prepare("SELECT 1 FROM payment_events WHERE provider = ? AND event_id = ?").get(name, e.id)) return true;
  const order = e.providerOrderId ? db.prepare("SELECT * FROM orders WHERE provider = ? AND provider_order_id = ?").get(name, e.providerOrderId) : null;
  let result = "ignored";
  if (e.refund) result = refundEvent(name, e.refund);
  else if (order && e.payment && ["payment.captured", "order.paid", "payment.failed"].includes(e.type)) result = settle(order, e.payment);
  // Saved last: if anything above throws, the provider sends the event again.
  db.prepare("INSERT OR IGNORE INTO payment_events (provider, event_id, type, order_id, result) VALUES (?, ?, ?, ?, ?)").run(name, e.id, e.type, order?.id || null, result);
  return true;
}

// Looks the order up at the provider: the buyer paid, but neither the browser nor the webhook told us.
export async function checkOrder(o) {
  const p = PROVIDERS[o.provider];
  if (!p?.find || !p.ready() || !o.provider_order_id) return;
  for (const pay of await p.find(o)) if (pay.status === "captured") settle(o, pay);
}

// Hourly: a payment whose browser closed and whose webhook was lost is still found.
export async function reconcile() {
  for (const o of db.prepare("SELECT * FROM orders WHERE status IN ('created','failed') AND provider_order_id IS NOT NULL AND created_at > datetime('now','-3 days') AND created_at < datetime('now','-5 minutes')").all()) {
    try {
      await checkOrder(o);
    } catch (e) {
      console.error(`Payment check failed for ${o.number}:`, e.message);
    }
  }
  db.prepare("UPDATE orders SET status = 'expired', updated_at = datetime('now') WHERE status IN ('created','failed') AND created_at < datetime('now','-3 days')").run();
}

// ------------------------------------------------ invoice

function issueInvoice(o, pay) {
  const c = getConfig("commerce");
  const billing = JSON.parse(o.billing);
  const snap = JSON.parse(o.snapshot);
  const ist = new Date(Date.now() + 5.5 * 3600_000);
  const y = ist.getUTCFullYear() - (ist.getUTCMonth() < 3 ? 1 : 0); // the financial year starts in April
  const fy = `${String(y).slice(2)}-${String(y + 1).slice(2)}`;
  const taxInvoice = Boolean(c.gstin && o.tax_paise > 0);
  // Without a GSTIN no tax may be shown, so the paper is a plain receipt with its own numbers.
  const series = taxInvoice ? `${c.invoicePrefix}/${fy}` : `${c.invoicePrefix}R/${fy}`;
  const sameState = billing.state.toLowerCase() === c.state.toLowerCase();
  const half = Math.floor(o.tax_paise / 2);
  const data = {
    title: taxInvoice ? "Tax invoice" : "Payment receipt", order: o.number, seller: { name: c.sellerName, address: c.address, state: c.state, gstin: c.gstin }, buyer: billing,
    item: `${snap.plan.name} package, ${snap.plan.durationDays} days${snap.propertyTitle ? ` (${snap.propertyTitle})` : ""}`, sac: taxInvoice ? c.sac : "",
    list: o.list_paise, discount: o.discount_paise, base: o.base_paise, rate: snap.gstRate, total: o.total_paise,
    taxes: !taxInvoice ? [] : sameState ? [["CGST", snap.gstRate / 2, o.tax_paise - half], ["SGST", snap.gstRate / 2, half]] : [["IGST", snap.gstRate, o.tax_paise]],
    payment: { method: pay.method || "", id: o.total_paise ? pay.id : "" },
  };
  db.prepare("INSERT INTO invoices (id, number, order_id, data, issued_at) VALUES (?, ?, ?, ?, ?)").run(nanoid(), `${series}/${String(next(`invoice:${series}`)).padStart(6, "0")}`, o.id, JSON.stringify(data), nowIso());
}

// ------------------------------------------------ refund

const refundedSum = (orderId) => db.prepare("SELECT IFNULL(SUM(amount_paise), 0) n FROM refunds WHERE order_id = ? AND status <> 'failed'").get(orderId).n;

// A refund told by webhook. It can arrive before our own request got its answer, so it is
// also found by our id in the notes.
function refundEvent(provider, e) {
  const r = db.prepare("SELECT * FROM refunds WHERE provider_refund_id = ?").get(e.id) || db.prepare("SELECT * FROM refunds WHERE id = ?").get(e.ref);
  if (r) {
    db.prepare("UPDATE refunds SET provider_refund_id = ? WHERE id = ?").run(e.id, r.id);
    if (e.status !== "pending" && r.status !== e.status) {
      finishRefund(r, e.status);
      endIfRefunded(r.order_id, r.reason);
      startWaiting();
    }
    return `refund ${e.status}`;
  }
  const pay = db.prepare("SELECT * FROM payments WHERE provider = ? AND provider_payment_id = ?").get(provider, e.paymentId);
  if (!pay || e.status !== "done") return `refund ${e.status}, not ours`;
  // Made in the provider's own panel. The package is left alone: staff decide.
  if (pay.status === "captured") db.prepare("UPDATE orders SET problem = 'Money was refunded in the payment company panel, not here. Check the amount there and the package.', updated_at = datetime('now') WHERE id = ?").run(pay.order_id);
  else db.prepare("UPDATE payments SET note = 'Refunded at the payment company' WHERE id = ?").run(pay.id);
  return "refund made outside";
}

// Everything paid back: the package ends.
function endIfRefunded(orderId, reason) {
  const o = getOrder(orderId);
  const s = refundedSum(orderId) >= o.total_paise && db.prepare("SELECT * FROM subscriptions WHERE order_id = ? AND status <> 'refunded'").get(orderId);
  if (!s) return;
  db.prepare("UPDATE subscriptions SET status = 'refunded', ends_at = COALESCE(ends_at, ?), note = ? WHERE id = ?").run(nowIso(), reason, s.id);
  endPromotions(s.id, "cancelled", "Refunded");
  if (s.property_id) refreshFeatured(s.property_id);
}

function finishRefund(r, status) {
  db.prepare("UPDATE refunds SET status = ?, done_at = ? WHERE id = ?").run(status, status === "done" ? nowIso() : null, r.id);
  const o = getOrder(r.order_id);
  const sum = refundedSum(o.id);
  db.prepare("UPDATE orders SET refunded_paise = ?, status = ?, problem = ?, updated_at = datetime('now') WHERE id = ?").run(sum, sum === 0 ? "paid" : sum >= o.total_paise ? "refunded" : "partially_refunded", status === "failed" ? "A refund failed at the provider. Check and send it again." : "", o.id);
  if (status === "done") notify(o.user_id, "package", "Refund sent", `₹${(r.amount_paise / 100).toLocaleString("en-IN")} for order ${o.number}.`, `/orders/${o.id}`);
}

// Full refund ends the package. UPI money is sent by staff from the bank first; this records it.
export async function refundOrder(order, { amountPaise, reason, reference, actorId }) {
  const pay = db.prepare("SELECT * FROM payments WHERE order_id = ? AND status = 'captured'").get(order.id);
  if (!pay || !["paid", "partially_refunded"].includes(order.status)) throw new OrderError("This order cannot be refunded.", 409);
  if (reason.length < 5) throw new OrderError("Write the reason for the refund.");
  if (!Number.isInteger(amountPaise) || amountPaise <= 0 || amountPaise > order.total_paise - refundedSum(order.id)) throw new OrderError("The amount is more than what is left to refund.");
  const manual = order.provider === "upi";
  if (manual && !/^[A-Za-z0-9]{8,30}$/.test(reference || "")) throw new OrderError("Enter the bank reference of the refund you sent.");
  const id = nanoid();
  // Saved before the money moves, so a second click cannot refund it twice.
  db.prepare("INSERT INTO refunds (id, order_id, payment_id, amount_paise, reason, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(id, order.id, pay.id, amountPaise, reason, actorId);
  let r;
  try {
    r = manual ? { id: reference, done: true } : await PROVIDERS[order.provider].refund(pay, amountPaise, id);
  } catch (e) {
    // A clear "no" from the provider can be tried again. After a timeout the money may have
    // moved, so the row stays pending and blocks a second refund until staff look.
    if (e instanceof PaymentError) db.prepare("UPDATE refunds SET status = 'failed' WHERE id = ?").run(id);
    else db.prepare("UPDATE orders SET problem = 'A refund got no answer. Check it at the provider.' WHERE id = ?").run(order.id);
    throw new OrderError(e instanceof PaymentError ? `The provider refused the refund: ${e.message}` : "The provider did not answer. Check the refund there before trying again.", 502);
  }
  db.transaction(() => {
    // The webhook may have been faster and already closed this refund.
    const now = db.prepare("SELECT status FROM refunds WHERE id = ?").get(id).status;
    db.prepare("UPDATE refunds SET provider_refund_id = ? WHERE id = ?").run(r.id, id);
    if (now === "pending") finishRefund({ id, order_id: order.id, amount_paise: amountPaise }, r.done ? "done" : "pending");
    endIfRefunded(order.id, reason);
  })();
  startWaiting();
}

// ------------------------------------------------ views

export function mapOrder(o) {
  const s = JSON.parse(o.snapshot);
  const inv = db.prepare("SELECT number FROM invoices WHERE order_id = ?").get(o.id);
  const sub = db.prepare("SELECT status, starts_at, ends_at FROM subscriptions WHERE order_id = ?").get(o.id);
  const r = (n) => n / 100;
  return {
    id: o.id, number: o.number, status: o.status, plan: s.plan, leadRules: s.leadRules, propertyId: o.property_id, propertyTitle: s.propertyTitle, billing: JSON.parse(o.billing), provider: o.provider,
    list: r(o.list_paise), discount: r(o.discount_paise), base: r(o.base_paise), tax: r(o.tax_paise), total: r(o.total_paise), refunded: r(o.refunded_paise), gstRate: s.gstRate, coupon: o.coupon_code,
    invoice: inv?.number || null, package: sub ? { status: sub.status, startsAt: sub.starts_at, endsAt: sub.ends_at } : null, problem: o.status === "failed" && o.provider === "upi" ? o.problem : "", createdAt: o.created_at, paidAt: o.paid_at,
  };
}
