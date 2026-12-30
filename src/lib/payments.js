// Payment providers behind one interface, so checkout never depends on one
// company. Card, UPI and bank details are typed on the provider's own form and
// never reach this server. To add Cashfree or PayU, add an object with:
//   ready()                      keys are set
//   start(order)                 -> { providerOrderId, client }  (client goes to the browser)
//   confirm(order, body)         -> payment, checked with the provider (throws when not genuine)
//   find(order)                  -> payments the provider has for this order
//   event(rawBody, headers)      -> { id, type, providerOrderId, payment, refund } or null if the signature is wrong
//   refund(payment, paise)       -> { id, done }
// payment = { id, amount, currency, method, status: captured | failed | pending }
import crypto from "crypto";
import QRCode from "qrcode";
import { isProduction, safeEqual } from "./security.js";

const env = (k) => (process.env[k] || "").trim();
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest("hex");
export class PaymentError extends Error {}

async function rzp(path, body) {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Basic ${Buffer.from(`${env("RAZORPAY_KEY_ID")}:${env("RAZORPAY_KEY_SECRET")}`).toString("base64")}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (res.status >= 500) throw new Error(`Razorpay answered ${res.status}`); // not a clear "no"
  if (!res.ok) throw new PaymentError(json?.error?.description || `Razorpay answered ${res.status}`);
  return json;
}
const fromRzp = (p) => ({ id: p.id, amount: p.amount, currency: p.currency, method: p.method || "", status: ["captured", "refunded"].includes(p.status) ? "captured" : p.status === "failed" ? "failed" : "pending" });
// Money that is only authorised is not ours yet.
const capture = async (p) => fromRzp(p.status === "authorized" ? await rzp(`/payments/${p.id}/capture`, { amount: p.amount, currency: p.currency }) : p);

const razorpay = {
  label: "UPI, cards and net banking",
  ready: () => Boolean(env("RAZORPAY_KEY_ID") && env("RAZORPAY_KEY_SECRET") && env("RAZORPAY_WEBHOOK_SECRET")),
  async start(order) {
    const o = await rzp("/orders", { amount: order.total_paise, currency: order.currency, receipt: order.number, notes: { order: order.id } });
    return { providerOrderId: o.id, client: razorpay.client({ ...order, provider_order_id: o.id }) };
  },
  client: (order) => ({ key: env("RAZORPAY_KEY_ID"), orderId: order.provider_order_id, amount: order.total_paise, currency: order.currency }),
  async confirm(order, b) {
    const id = String(b?.razorpay_payment_id || "");
    if (!/^pay_\w+$/.test(id) || !safeEqual(hmac(env("RAZORPAY_KEY_SECRET"), `${order.provider_order_id}|${id}`), String(b?.razorpay_signature || ""))) throw new PaymentError("The payment signature is not valid.");
    const p = await rzp(`/payments/${id}`);
    if (p.order_id !== order.provider_order_id) throw new PaymentError("This payment belongs to another order.");
    return capture(p);
  },
  async find(order) {
    const { items } = await rzp(`/orders/${order.provider_order_id}/payments`);
    return Promise.all(items.map(capture));
  },
  event(raw, headers) {
    if (!raw || !razorpay.ready() || !safeEqual(hmac(env("RAZORPAY_WEBHOOK_SECRET"), raw), String(headers["x-razorpay-signature"] || ""))) return null;
    const b = JSON.parse(raw.toString("utf8"));
    const p = b.payload?.payment?.entity;
    const r = b.payload?.refund?.entity;
    return {
      id: String(headers["x-razorpay-event-id"] || crypto.createHash("sha256").update(raw).digest("hex")), type: String(b.event || ""),
      providerOrderId: p?.order_id || "", payment: p ? fromRzp(p) : null,
      refund: r ? { id: r.id, status: r.status === "processed" ? "done" : r.status === "failed" ? "failed" : "pending" } : null,
    };
  },
  async refund(payment, paise) {
    const r = await rzp(`/payments/${payment.provider_payment_id}/refund`, { amount: paise });
    return { id: r.id, done: r.status === "processed" };
  },
};

// The amount and order number are inside the QR, so nothing is typed by hand.
function qrSvg(text) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
  let d = "";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y * size + x]) d += `M${x + 2} ${y + 2}h1v1h-1z`;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size + 4} ${size + 4}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size + 4}v${size + 4}H0z"/><path d="${d}"/></svg>`)}`;
}

// The buyer pays from their UPI app and types the reference; staff compare it
// with the bank before anything starts.
const upi = {
  label: "UPI transfer, checked by our team",
  ready: () => Boolean(env("UPI_ID")),
  start: async (order) => ({ providerOrderId: null, client: upi.client(order) }),
  client(order) {
    const id = env("UPI_ID"), name = env("UPI_NAME") || "HomiqueGuide";
    const link = `upi://pay?pa=${encodeURIComponent(id).replace("%40", "@")}&pn=${encodeURIComponent(name)}&am=${(order.total_paise / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(order.number)}`;
    return { upiId: id, upiName: name, link, qr: qrSvg(link) };
  },
};

// Development only: buttons instead of a bank. Cannot be switched on in production.
const test = {
  label: "Test payment (no money moves)",
  ready: () => !isProduction() && env("PAYMENTS_TEST") === "true",
  start: async (order) => ({ providerOrderId: `test_${order.id}`, client: { test: true } }),
  client: () => ({ test: true }),
  confirm: async (order, b) => ({ id: `testpay_${order.id}_${b?.result === "fail" ? "f" : "ok"}`, amount: order.total_paise, currency: order.currency, method: "test", status: b?.result === "fail" ? "failed" : "captured" }),
  find: async () => [],
  refund: async (payment) => ({ id: `testrf_${crypto.randomUUID()}_${payment.id}`, done: true }),
};

export const PROVIDERS = { razorpay, upi, test };
export const readyProviders = () => Object.keys(PROVIDERS).filter((k) => PROVIDERS[k].ready());
