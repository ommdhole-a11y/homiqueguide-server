// The invoice or receipt as a PDF, drawn from the saved copy (never from live data).
import fs from "fs";
import * as fontkit from "fontkit";
import PDFDocument from "pdfkit";
import sharp from "sharp";

const asset = (name) => new URL(`../../assets/${name}`, import.meta.url);
const INK = "#17172B";
const TEXT = "#4A4A63";
const MUTED = "#74748A";
const BRAND = "#6633EC";
const SOFT = "#F5F2FE";
const LINE = "#E4DFF5";
const L = 48;
const R = 547;

// The logo and the fonts are read once. The fonts are DM Sans with the rupee sign.
let files;
const load = () => (files ||= (async () => ({
  logo: await sharp(fs.readFileSync(asset("logo.svg")), { density: 150 }).resize({ width: 900 }).png().toBuffer(),
  regular: fs.readFileSync(asset("fonts/dm-sans-regular.ttf")), bold: fs.readFileSync(asset("fonts/dm-sans-bold.ttf")),
}))().catch((e) => { files = null; throw e; }));
export const logoPng = async () => (await load()).logo;

const rs = (p) => `₹${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
const METHODS = { upi: "UPI", card: "Card", netbanking: "Netbanking", wallet: "Wallet", emi: "EMI", paylater: "Pay later", coupon: "Coupon", test: "Test" };

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : "");
  const [size, name] = [[1e7, "crore"], [1e5, "lakh"], [1e3, "thousand"], [100, "hundred"]].find(([s]) => n >= s);
  return `${words(Math.floor(n / size))} ${name}${n % size ? ` ${words(n % size)}` : ""}`;
}
export function inWords(paise) {
  const s = `${words(Math.floor(paise / 100))} rupees${paise % 100 ? ` and ${words(paise % 100)} paise` : ""} only`;
  return s[0].toUpperCase() + s.slice(1);
}

export const invoiceFile = (inv) => `${inv.number.replace(/\//g, "-")}.pdf`;

export async function invoicePdf(inv) {
  const { logo, regular, bold } = await load();
  const d = JSON.parse(inv.data);
  const doc = new PDFDocument({ size: "A4", margin: 0, font: null, info: { Title: `${d.title} ${inv.number}`, Author: "HomiqueGuide" } });
  const out = new Promise((ok, no) => { const parts = []; doc.on("data", (b) => parts.push(b)); doc.on("end", () => ok(Buffer.concat(parts))); doc.on("error", no); });
  doc.registerFont("regular", regular).registerFont("bold", bold).font("regular");
  // Letters the font does not have (Indian scripts) would print as empty boxes.
  const has = fontkit.create(regular);
  const plain = (s) => [...String(s ?? "")].filter((c) => c === "\n" || has.hasGlyphForCodePoint(c.codePointAt(0))).join("").trim();
  // Writes text and returns where it ends.
  const t = (s, x, y, { size = 10, color = TEXT, b = false, ...o } = {}) => {
    doc.font(b ? "bold" : "regular").fontSize(size).fillColor(color).text(plain(s), x, y, { lineGap: 2, ...o });
    return doc.y;
  };
  const right = (s, y, o) => t(s, 300, y, { width: R - 300, align: "right", ...o });
  const rule = (y) => doc.moveTo(L, y).lineTo(R, y).lineWidth(0.8).strokeColor(LINE).stroke();

  doc.rect(0, 0, 595.28, 7).fill(BRAND);
  doc.image(logo, L, 38, { width: 138 });
  right(d.title, 40, { size: 20, b: true, color: INK });
  right(`No. ${inv.number}`, 68);

  // Amount, date and order in one strip.
  doc.roundedRect(L, 106, R - L, 68, 10).fill(SOFT);
  t("Amount paid", L + 20, 120, { size: 9, color: MUTED });
  t(rs(d.total), L + 20, 134, { size: 22, b: true, color: BRAND });
  const date = new Date(inv.issued_at).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  [["Date", date, 236], ["Order", d.order, 348]].forEach(([k, v, x]) => { t(k, x, 124, { size: 9, color: MUTED }); t(v, x, 139, { size: 10.5, b: true, color: INK, lineBreak: false }); });
  doc.roundedRect(R - 66, 128, 48, 24, 12).fill("#16A34A");
  t("Paid", R - 66, 133.5, { size: 10.5, b: true, color: "#FFFFFF", width: 48, align: "center" });

  const block = (title, [name, ...more], x) => {
    t(title, x, 208, { size: 9, color: MUTED });
    const y = t(name, x, 222, { size: 11.5, b: true, color: INK, width: 235 });
    return t(more.filter(Boolean).join("\n"), x, y + 1, { width: 235 });
  };
  const b = d.buyer;
  const place = [[b.city, b.state].filter(Boolean).join(", "), b.postalCode].filter(Boolean).join(" ");
  let y = Math.max(
    block("From", [d.seller.name, d.seller.address, d.seller.state, d.seller.gstin && `GSTIN ${d.seller.gstin}`], L),
    block("Billed to", [b.businessName || b.name, b.businessName && b.name, b.address, place, b.phone, b.email, b.gstin && `GSTIN ${b.gstin}`], 312),
  ) + 26;

  doc.roundedRect(L, y, R - L, 28, 6).fill(INK);
  t("Description", L + 14, y + 8, { b: true, color: "#FFFFFF" });
  t("Amount", 400, y + 8, { b: true, color: "#FFFFFF", width: R - 414, align: "right" });
  y += 42;
  const row = (label, value, o = {}) => {
    const end = t(label, o.x || L + 14, y, { width: 330, ...o });
    t(value, 400, y, { ...o, x: undefined, width: R - 414, align: "right" });
    y = Math.max(end, doc.y) + 8;
  };
  row(d.item, rs(d.list), { size: 11, color: INK });
  if (d.sac) { y -= 7; row(`SAC ${d.sac}`, "", { size: 9, color: MUTED }); }
  y += 2; rule(y); y += 12;
  const sum = { x: 312, width: 120 };
  if (d.discount) row("Discount", `- ${rs(d.discount)}`, sum);
  if (d.taxes.length) { row("Taxable value", rs(d.base), sum); for (const [n, r, a] of d.taxes) row(`${n} ${r}%`, rs(a), sum); }
  doc.roundedRect(298, y - 2, R - 298, 34, 8).fill(SOFT);
  y += 6;
  row("Total paid", rs(d.total), { ...sum, size: 13, b: true, color: INK });
  y += 18;

  t("Amount in words", L, y, { size: 9, color: MUTED });
  y = t(inWords(d.total), L, y + 13, { color: INK, width: R - L }) + 10;
  // Receipts made before the payment details were saved do not have them.
  if (d.payment) {
    t("Paid by", L, y, { size: 9, color: MUTED });
    y = t([METHODS[d.payment.method] || d.payment.method, d.payment.id && `Payment ID ${d.payment.id}`].filter(Boolean).join("   "), L, y + 13, { color: INK, width: R - L }) + 10;
  }
  if (d.taxes.length) t(`Place of supply ${b.state}`, L, y, { size: 9, color: MUTED });

  rule(758);
  t("Thank you for choosing HomiqueGuide", L, 770, { size: 11, b: true, color: INK });
  t("This document was made by a computer and needs no signature.", L, 787, { size: 9, color: MUTED });
  right("contact@homiqueguide.com\nhomiqueguide.com", 771, { size: 9, color: BRAND });
  doc.end();
  return out;
}
