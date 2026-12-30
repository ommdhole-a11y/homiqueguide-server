// The QR card of a public page (lib/qrSubjects.js says what is on it): logo or
// photo, name and a QR code that opens the page. PNG for WhatsApp and screens, PDF (A4) for printing.
// Text is drawn as shapes from our own font file, so the server needs no fonts.
import fs from "fs";
import * as fontkit from "fontkit";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import sharp from "sharp";
import { readImage } from "./shareImage.js";
import { SITE } from "./whatsapp.js";

const W = 1240; // A-series shape, so it prints on A4, A5 or A6 without white strips
const H = 1754;
const INK = "#17172B";
const GREY = "#55556D";
const BRAND = "#6633EC";
const asset = (name) => new URL(`../../assets/${name}`, import.meta.url);

let fonts;
const font = (weight) => {
  fonts ||= { file: fontkit.create(fs.readFileSync(asset("fonts/dm-sans.woff2"))) };
  return (fonts[weight] ||= fonts.file.getVariation({ wght: weight }));
};
const widthOf = (text, size, weight) => (font(weight).layout(text).advanceWidth * size) / 1000;

// One centred line of text as an SVG path.
function line(text, y, size, weight, color, cx = W / 2) {
  const run = font(weight).layout(text);
  const k = size / 1000;
  let x = 0;
  const glyphs = run.glyphs.map((g, i) => {
    const p = run.positions[i];
    const d = `<path transform="translate(${x + p.xOffset} ${p.yOffset})" d="${g.path.toSVG()}"/>`;
    x += p.xAdvance;
    return d;
  });
  return `<g fill="${color}" transform="translate(${cx - (x * k) / 2} ${y}) scale(${k} ${-k})">${glyphs.join("")}</g>`;
}
// Splits text into lines that fit; what does not fit in `max` lines ends in "…".
function wrap(text, size, weight, width, max) {
  const lines = [];
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && widthOf(next, size, weight) <= width) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  const out = lines.slice(0, max);
  const last = out.length - 1;
  if (last >= 0 && (lines.length > max || widthOf(out[last], size, weight) > width)) {
    while (out[last].length > 1 && widthOf(`${out[last]}…`, size, weight) > width) out[last] = out[last].slice(0, -1);
    out[last] = `${out[last].trim()}…`;
  }
  return out;
}

const pageLink = (s) => `${SITE()}${s.path}`;
const codeLink = (s) => `${pageLink(s)}?utm_source=qr`;

// Square code with our mark in the middle. Level Q still reads with a quarter
// of it covered; the mark covers about 4%.
function qrShape(text, x, y, size, mark) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "Q" });
  const n = modules.size;
  const u = size / n;
  const eye = (r, c) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  const hole = Math.ceil(n * 0.2) | 1;
  const from = (n - hole) / 2;
  const path = { eye: "", dot: "" };
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!modules.get(r, c) || (r >= from && r < from + hole && c >= from && c < from + hole)) continue;
    path[eye(r, c) ? "eye" : "dot"] += `M${c} ${r}h1v1h-1z`;
  }
  const m = (hole - 1) * u;
  return `<g transform="translate(${x} ${y}) scale(${u})" shape-rendering="crispEdges"><path d="${path.dot}" fill="${INK}"/><path d="${path.eye}" fill="${BRAND}"/></g>
    <image href="${mark}" x="${x + (size - m) / 2}" y="${y + (size - m) / 2}" width="${m}" height="${m}"/>`;
}
const pngUri = async (input, w, h, opts) => `data:image/png;base64,${(await sharp(input, opts).resize(w, h, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()).toString("base64")}`;

async function draw(b, scale) {
  const parts = [`<rect width="${W}" height="${H}" fill="#fff"/><rect width="${W}" height="18" fill="${BRAND}"/>`];
  // 1. Who it is
  const input = b.image ? await readImage(b.image).catch(() => null) : null;
  const photos = (await Promise.all((b.photos || []).map((u) => readImage(u).catch(() => null)))).filter(Boolean);
  let y = 78;
  if (photos.length) {
    // Up to three photos side by side, each whole over a blurred copy of itself.
    const gap = 8;
    const w = Math.floor((W - gap * (photos.length - 1)) / photos.length);
    const cells = await Promise.all(photos.map(async (photo) => {
      const back = await sharp(photo).resize(w, 470, { fit: "cover" }).blur(24).modulate({ brightness: 0.7 }).toBuffer();
      const front = await sharp(photo).resize(w, 470, { fit: "inside" }).toBuffer();
      return sharp(back).composite([{ input: front }]).jpeg({ quality: 88 }).toBuffer();
    }));
    cells.forEach((jpg, i) => parts.push(`<image href="data:image/jpeg;base64,${jpg.toString("base64")}" x="${i * (w + gap)}" y="18" width="${w}" height="470"/>`));
    y = 310;
  } else if (input) {
    parts.push(`<image href="${await pngUri(input, 1040, 380)}" x="${W / 2 - 260}" y="${y}" width="520" height="190"/>`);
  } else {
    const first = b.title.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
    parts.push(`<rect x="${W / 2 - 85}" y="${y + 10}" width="170" height="170" rx="44" fill="#F1EBFE"/>${line(first, y + 122, 80, 800, BRAND)}`);
  }
  y += 190;
  const size = [76, 64, 54].find((s) => wrap(b.title, s, 800, 1060, 9).length <= (s === 76 ? 1 : 2)) || 48;
  for (const t of wrap(b.title, size, 800, 1060, 2)) parts.push(line(t, (y += size * 1.12), size, 800, INK));
  if (b.sub) {
    y += 18;
    for (const t of wrap(b.sub, 32, 400, 980, size === 76 ? 2 : 1)) parts.push(line(t, (y += 46), 32, 400, GREY));
  }
  // 2. The code, on the space left above the contact block
  const address = b.lines.filter(Boolean).join(", ");
  const bottom = address ? 1290 : 1330;
  const box = Math.min(720, bottom - y - 125);
  const top = y + 38 + (bottom - y - 125 - box) / 2;
  const pad = 46; // the clear edge a scanner needs
  parts.push(`<rect x="${(W - box) / 2}" y="${top}" width="${box}" height="${box}" rx="40" fill="#fff" stroke="#DDD5F7" stroke-width="5"/>`);
  parts.push(qrShape(codeLink(b), (W - box) / 2 + pad, top + pad, box - pad * 2, await pngUri(fs.readFileSync(asset("logo-mark.svg")), 400, 400, { density: 300 })));
  parts.push(line(b.scan, top + box + 62, 40, 700, INK));
  // 3. Contact
  y = bottom + 45;
  parts.push(`<rect x="90" y="${y}" width="${W - 180}" height="118" rx="30" fill="#F1EBFE"/>${line(wrap(b.big, 66, 800, 980, 1)[0], y + 82, 66, 800, BRAND)}`);
  y += 118;
  for (const t of wrap(address, 30, 400, 1040, 2)) parts.push(line(t, (y += 46), 30, 400, GREY));
  if (b.small) parts.push(line(wrap(b.small, 28, 600, 1040, 1)[0], (y += 46), 28, 600, GREY));
  // 4. Us
  parts.push(`<rect y="${H - 122}" width="${W}" height="122" fill="#F7F7FB"/><image href="${await pngUri(fs.readFileSync(asset("logo.svg")), 640, 208, { density: 150 })}" x="90" y="${H - 95}" width="210" height="68"/>`);
  const link = wrap(b.print || pageLink(b).replace(/^https?:\/\//, ""), 28, 600, 780, 1)[0];
  parts.push(line(link, H - 51, 28, 600, INK, W - 90 - widthOf(link, 28, 600) / 2));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * scale}" height="${H * scale}" viewBox="0 0 ${W} ${H}">${parts.join("")}</svg>`;
  return sharp(Buffer.from(svg), { limitInputPixels: 40_000_000 }).flatten({ background: "#fff" }).png({ compressionLevel: 9, palette: false }).toBuffer();
}

// Only the code, for small places such as the top of the page and the dashboard.
async function drawCode(b) {
  const mark = await pngUri(fs.readFileSync(asset("logo-mark.svg")), 300, 300, { density: 300 });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#fff"/>${qrShape(codeLink(b), 40, 40, 560, mark)}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const cache = new Map(); // by content, so a changed page draws anew
export async function qrCard(b, kind) {
  const key = `${kind}|${JSON.stringify(b)}`;
  if (cache.has(key)) return cache.get(key);
  let file = kind === "code" ? await drawCode(b) : await draw(b, kind === "pdf" ? 2 : 1);
  if (kind === "pdf") {
    const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: `${b.title} QR card` } });
    const chunks = [];
    const done = new Promise((ok, no) => { doc.on("data", (c) => chunks.push(c)); doc.on("end", ok); doc.on("error", no); });
    doc.image(file, 0, 0, { width: doc.page.width, height: doc.page.height });
    doc.end();
    await done;
    file = Buffer.concat(chunks);
  }
  cache.set(key, file);
  if (cache.size > 30) cache.delete(cache.keys().next().value);
  return file;
}
