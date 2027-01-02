// Sends the receipt to the buyer once an order is paid: by email with the PDF,
// and on WhatsApp when the buyer asked for that at checkout.
import db from "../db.js";
import { emailConfigured, emailIsDevMode, sendReceiptEmail } from "../services/email.js";
import { invoiceFile, invoicePdf, logoPng } from "./invoicePdf.js";
import { DASH } from "./whatsapp.js";
import { receiptWhatsApp } from "./waCampaign.js";

export const getInvoice = (orderId) => db.prepare("SELECT * FROM invoices WHERE order_id = ?").get(orderId);

export async function sendReceipt(o) {
  const inv = getInvoice(o.id);
  if (!inv) return;
  const plan = JSON.parse(o.snapshot).plan.name;
  const buyer = JSON.parse(o.billing);
  const amount = `₹${(o.total_paise / 100).toLocaleString("en-IN")}`;
  if (buyer.whatsapp) receiptWhatsApp({ orderId: o.id, phone: buyer.phone, name: buyer.name, plan, amount, number: inv.number });
  if (!emailConfigured() && !emailIsDevMode()) return;
  const account = db.prepare("SELECT email FROM users WHERE id = ? AND deleted_at IS NULL").get(o.user_id)?.email;
  const [pdf, logo] = await Promise.all([invoicePdf(inv), logoPng()]);
  // The billing address can differ from the login; the account holder always gets a copy.
  for (const to of new Set([buyer.email, account].filter(Boolean).map((e) => e.toLowerCase()))) {
    await sendReceiptEmail({ to, name: buyer.name, plan, amount, order: o.number, number: inv.number, link: `${DASH()}/orders/${o.id}`, file: invoiceFile(inv), pdf, logo }).catch((e) => console.error("Receipt email failed:", e.message));
  }
}
