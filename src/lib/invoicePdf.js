// The invoice or receipt as a PDF, drawn from the saved copy (never from live data).
import PDFDocument from "pdfkit";

// The built-in PDF fonts have no rupee sign or Indian scripts.
const rs = (p) => `Rs. ${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
const plain = (s) => String(s ?? "").replace(/[–—]/g, "-").replace(/₹/g, "Rs. ").replace(/[^\n\x20-\x7e\xa0-\xff]/g, "");

export function invoicePdf(inv) {
  const d = JSON.parse(inv.data);
  const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `${d.title} ${inv.number}`, Author: "HomiqueGuide" } });
  const t = (s, x, y, o = {}) => doc.text(plain(s), x, y, o);
  doc.fillColor("#6633EC").font("Helvetica-Bold").fontSize(20); t("HomiqueGuide", 50, 50);
  doc.fillColor("#17172B").fontSize(16); t(d.title, 300, 50, { width: 245, align: "right" });
  doc.font("Helvetica").fontSize(10).fillColor("#4A4A63");
  t(`No. ${inv.number}\nDate ${new Date(Date.parse(inv.issued_at) + 5.5 * 3600_000).toISOString().slice(0, 10)}\nOrder ${d.order}`, 300, 74, { width: 245, align: "right" });
  const block = (title, lines, x) => {
    doc.font("Helvetica-Bold").fillColor("#17172B"); t(title, x, 140);
    doc.font("Helvetica").fillColor("#4A4A63"); t(lines.filter(Boolean).join("\n"), x, 156, { width: 235 });
  };
  block("From", [d.seller.name, d.seller.address, d.seller.state, d.seller.gstin && `GSTIN ${d.seller.gstin}`], 50);
  const b = d.buyer;
  block("Billed to", [b.businessName || b.name, b.businessName && b.name, b.address, `${b.city}, ${b.state} ${b.postalCode}`, b.gstin && `GSTIN ${b.gstin}`], 310);
  let y = 290;
  const row = (label, value, bold) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fillColor(bold ? "#17172B" : "#4A4A63");
    t(label, 50, y, { width: 360 });
    const h = doc.y;
    t(value, 420, y, { width: 125, align: "right" });
    y = Math.max(h, doc.y) + 8;
  };
  const line = () => { doc.moveTo(50, y).lineTo(545, y).strokeColor("#DDD9EE").stroke(); y += 10; };
  row("Description", "Amount", true); line();
  row(`${d.item}${d.sac ? `  (SAC ${d.sac})` : ""}`, rs(d.list));
  if (d.discount) row("Discount", `- ${rs(d.discount)}`);
  if (d.taxes.length) { line(); row("Taxable value", rs(d.base)); for (const [n, r, a] of d.taxes) row(`${n} ${r}%`, rs(a)); }
  line(); row("Total paid", rs(d.total), true);
  doc.fontSize(9).font("Helvetica").fillColor("#74748A");
  if (d.taxes.length) t(`Place of supply: ${b.state}. Prices include GST where shown on the website.`, 50, y + 20, { width: 495 });
  t("This document was made by a computer and needs no signature. Questions: contact@homiqueguide.com", 50, y + 40, { width: 495 });
  doc.end();
  return doc;
}
