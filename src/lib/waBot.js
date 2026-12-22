// The WhatsApp assistant: a button menu, property search that leaves a lead for
// the team, and a full property upload with photos. Every message in a flow
// updates one small record per phone (wa_contacts: step + data), so a chat can
// stop and go on later. Free text works at any step.
import db from "../db.js";
import { audit } from "./security.js";
import { smartSearch } from "./search.js";
import { parseQuery } from "./queryParser.js";
import { transcribe } from "./ai/router.js";
import { readFields, insertListing, replaceMedia, MEDIA_MAX } from "./listingWrite.js";
import { submitForReview } from "./moderation.js";
import { createAccount, getUserByEmail, getUserByPhone } from "./accounts.js";
import { normalizeEmail, maskEmail, cleanString } from "./validate.js";
import { createListingLead, addWhatsAppLead } from "./leads.js";
import { listingImageName } from "./seo.js";
import { saveAsWebp, isRasterImage, deleteUploadIfUnused } from "../routes/uploads.js";
import { inr } from "./alerts.js";
import { SITE, DASH, waSent, waLimits, sendText, sendButtons, sendList, media, finishPhoneCheck } from "./whatsapp.js";

const FLOW_MS = 24 * 3600_000;
const DAY_MESSAGES = 100;
const DAY_PHOTOS = 80;
const PHOTO_WAIT = () => Number(process.env.WA_PHOTO_WAIT_MS) || 6000;

// ------------------------------------------------ small helpers

const FLAT = { category: "residential", type: "Apartment" };
const KINDS = {
  flat: ["Flat / Apartment", FLAT],
  house: ["Independent house", { category: "residential", type: "Independent House" }],
  villa: ["Villa / Bungalow", { category: "residential", type: "Villa" }],
  plot: ["Plot", { category: "land", type: "Residential Plot" }],
  farm: ["Farm land", { category: "land", type: "Agricultural Land" }],
  shop: ["Shop", { category: "commercial", type: "Shop" }],
  office: ["Office", { category: "commercial", type: "Office" }],
  godown: ["Warehouse / Godown", { category: "commercial", type: "Warehouse" }],
};
const kindName = (l) => Object.values(KINDS).find(([, k]) => k.type === l.type)?.[0] || l.type || "";

function kindOf(text) {
  const t = text.toLowerCase();
  if (/farm|kheti|\bkhet\b|agricultur/.test(t)) return KINDS.farm[1];
  if (/villa|bungalow|bangla/.test(t)) return KINDS.villa[1];
  if (/godown|warehouse/.test(t)) return KINDS.godown[1];
  if (/\bflat|apartment/.test(t)) return FLAT;
  if (/\bhouse|makan|\bkothi/.test(t)) return KINDS.house[1];
  const f = parseQuery(text);
  if (f.category === "land") return KINDS.plot[1];
  if (f.category === "commercial" && f.type) return { category: "commercial", type: f.type };
  return null;
}

const UNITS = [[/sq\.?\s*(?:ft|feet|foot)|sqft|square\s*f(?:ee|oo)t/, "sqft", 1], [/gu?ntha/, "sqft", 1089], [/sq\.?\s*(?:yd|yard)s?|gaj|\bvar\b/, "sqyd", 1], [/sq\.?\s*m(?:t|tr|eter|etre)?s?\b|sqm/, "sqm", 1], [/acres?|ekar/, "acre", 1]];
const UNIT_LABEL = { sqft: "sq ft", sqyd: "sq yard", sqm: "sq m", acre: "acre" };
const SIZE = /(\d[\d,]*(?:\.\d+)?)\s*(sq\.?\s*(?:ft|feet|foot|yd|yards?|m\w*)|sqft|sqm|square\s*f(?:ee|oo)t|gu?ntha|gaj|var|acres?|ekar)\b/i;
export function readSize(text) {
  const m = SIZE.exec(text);
  if (!m) return null;
  const [, unit, times] = UNITS.find(([re]) => re.test(m[2].toLowerCase())) || UNITS[0];
  const n = Number(m[1].replace(/,/g, "")) * times;
  return n > 0 ? { n, unit, rest: text.replace(m[0], " ") } : null;
}
const title = (s) => s.toLowerCase().replace(/(^|[\s-])[a-z]/g, (c) => c.toUpperCase());
// Words that can be a place name: letters only, short.
const placeName = (s) => {
  const t = String(s || "").replace(/\s+/g, " ").replace(/^(in|near|city|area)\s+/i, "").replace(/\s+(mein|me|city|area)$/i, "").trim();
  return /^[\p{L}\p{M}][\p{L}\p{M}\d .'&/-]{1,59}$/u.test(t) && !/\d{5,}/.test(t) && t.split(" ").length <= 6 ? title(t) : "";
};
// "Baner, Pune" / "Baner Pune" / "Pune" -> { locality, city }
export function readPlace(text) {
  const parts = text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts.at(-1);
    return { city: parseQuery(last).city || placeName(last), locality: placeName(parts.slice(0, -1).join(" ")) };
  }
  const f = parseQuery(text);
  if (!f.city) return { city: "", locality: placeName(text) };
  const left = text.replace(new RegExp(f.city, "i"), " ").replace(/\b(bengaluru|bombay|gurgaon|nasik|cochin|mysore|mangalore|vizag|calcutta)\b/i, " ").replace(/\b(mein|me|in|city)\b/gi, " ");
  return { city: f.city, locality: f.locality || placeName(left) };
}

const wantsToList = (t) => /(bech(na|ni|ne|na hai)\b|\bsell\b|rent (pe|par|out)|kiraye? (pe|par) (dena|deni)|list (my|karna|kar do)|post (my|property)|upload|listing (banao|banani|dalo|daalna)|बेचना|किराये पर देना)/i.test(t);
const MENU = /^\s*(hi+|hello+|hey+|hii+|namaste|namaskar|menu|start|help|shuru|home)\b[\s!.]*$/i;
const STOP = /^\s*(cancel|stop|band karo|rehne do|exit|quit)\s*[.!]*\s*$/i;
const YES = /^\s*(haan|han|ha|yes|ok|okay|confirm|theek hai|done|ho gaya|hogaya|bas|हाँ|हां)\b/i;

export function draftFromText(text) {
  const f = parseQuery(text);
  const size = readSize(text);
  const kind = kindOf(text);
  const p = parseQuery(size ? size.rest : text);
  const l = {
    purpose: /rent|kiray|किराय/i.test(text) ? "rent" : /bech|\bsell\b|\bsale\b|बेच/i.test(text) ? "sale" : undefined,
    ...(kind || {}), bhk: f.bhk ?? undefined, price: p.maxPrice || p.minPrice || undefined,
    city: f.city || undefined, locality: f.locality || undefined, furnishing: f.furnishing || undefined,
  };
  if (l.bhk != null && !l.category) l.category = "residential";
  if (size) Object.assign(l, l.category === "land" ? { plotArea: size.n } : { carpetArea: size.n }, { areaUnit: size.unit });
  return Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined));
}

// ------------------------------------------------ state

const load = (phone) => {
  const r = db.prepare("SELECT * FROM wa_contacts WHERE phone = ?").get(phone);
  const fresh = r.state_at && Date.now() - Date.parse(r.state_at) < FLOW_MS;
  if (!fresh && r.step === "list") dropPhotos({ data: JSON.parse(r.data) });
  return { phone, name: r.name || "", step: fresh ? r.step : "", data: fresh ? JSON.parse(r.data || "{}") : {} };
};
const save = (c, step, data = c.data) => {
  Object.assign(c, { step, data });
  db.prepare("UPDATE wa_contacts SET step = ?, data = ?, state_at = ? WHERE phone = ?").run(step, JSON.stringify(data), new Date().toISOString(), c.phone);
};
const count = (phone, kind) => db.prepare("INSERT INTO usage_limits (day, who, kind, n) VALUES (date('now'), ?, ?, 1) ON CONFLICT(day, who, kind) DO UPDATE SET n = n + 1 RETURNING n").get(phone, kind).n;

function dropPhotos(c) {
  const used = (url) => Boolean(db.prepare("SELECT 1 FROM property_media WHERE url = ?").get(url));
  for (const url of c.data.photos || []) deleteUploadIfUnused(url, used);
}
// Nightly: chats left half way lose their details and unused photos.
export function cleanFlows() {
  const old = db.prepare("SELECT phone, data FROM wa_contacts WHERE data <> '{}' AND state_at < ?").all(new Date(Date.now() - FLOW_MS).toISOString());
  for (const r of old) {
    dropPhotos({ data: JSON.parse(r.data) });
    db.prepare("UPDATE wa_contacts SET step = '', data = '{}' WHERE phone = ?").run(r.phone);
  }
}

// One phone's messages run one after another: photos arrive in a burst.
const queues = new Map();
function enqueue(phone, job) {
  const next = (queues.get(phone) || Promise.resolve()).then(job).catch((e) => console.error("WhatsApp message failed:", e.message));
  queues.set(phone, next);
  next.then(() => queues.get(phone) === next && queues.delete(phone));
  return next;
}
// Many photos get one answer, a few seconds after the last one.
const timers = new Map();
function later(phone, job) {
  clearTimeout(timers.get(phone));
  const t = setTimeout(() => {
    timers.delete(phone);
    enqueue(phone, job);
  }, PHOTO_WAIT());
  t.unref?.();
  timers.set(phone, t);
}
const cancelLater = (phone) => {
  clearTimeout(timers.get(phone));
  timers.delete(phone);
};

const lead = (c, interest, message, budget = "") => addWhatsAppLead({ phone: c.phone, name: c.name || "WhatsApp user", interest, message, budget });

// ------------------------------------------------ menu

const menu = (c) => {
  save(c, "", {});
  return sendButtons(c.phone,
    `Namaste${c.name ? ` ${c.name.split(" ")[0]}` : ""}! HomiqueGuide mein aapka swagat hai.\n\nMain property dhoondhne mein, ya aapki property free mein list karne mein madad kar sakta hoon. Neeche se chuniye, ya seedha likhiye, jaise: Nagpur 2BHK rent 15k\n\nAage badhne par hamari team aapko is number par contact kar sakti hai. Privacy: ${SITE()}/privacy-policy`,
    [["list", "List my property"], ["find", "Find a property"], ["more", "Other services"]]);
};
const services = (c) => sendButtons(c.phone,
  `Hamari free services:\n\nEMI aur doosre calculators:\n${SITE()}/calculators\n\nProperty papers ki jaanch:\n${SITE()}/document-check\n\nProperty advisor:\n${SITE()}/advisor\n\nSafe kharidari guide:\n${SITE()}/safety-guide\n\nTeam se baat karni hai to neeche dabaiye.`,
  [["call", "Team se baat"], ["find", "Find a property"], ["list", "List my property"]]);

// ------------------------------------------------ find a property

const FIND = ["purpose", "city", "kind", "bhk", "budget"];
const BUDGET = {
  sale: [[3e6, "30 lakh tak"], [5e6, "50 lakh tak"], [7.5e6, "75 lakh tak"], [1e7, "1 crore tak"], [2e7, "2 crore tak"], [5e7, "5 crore tak"]],
  rent: [[1e4, "10,000 tak"], [15e3, "15,000 tak"], [25e3, "25,000 tak"], [4e4, "40,000 tak"], [75e3, "75,000 tak"], [15e4, "1.5 lakh tak"]],
};
function findMissing({ f, skip = [] }) {
  const has = { purpose: f.purpose, city: f.city, kind: f.category || f.type, bhk: f.bhk != null || (f.category && f.category !== "residential") || skip.includes("kind"), budget: f.maxPrice || f.minPrice };
  return FIND.find((k) => !has[k] && !skip.includes(k));
}
const BHK_ROWS = (p, any) => [...[1, 2, 3, 4, 5].map((n) => [`${p}:${n}`, `${n} BHK`]), [`${p}:0`, "1 RK / Studio"], ...(any ? [[`${p}:any`, "Koi bhi"]] : [])];

function askFind(c, again = false) {
  const k = findMissing(c.data);
  if (!k) return results(c);
  const sorry = again ? "Yeh samajh nahi aaya.\n\n" : "";
  if (k === "purpose") return sendButtons(c.phone, `${sorry}Aap kya dhoondh rahe hain?`, [["f:sale", "Kharidna hai"], ["f:rent", "Rent par chahiye"], ["f:project", "Naya project"]]);
  if (k === "city") {
    const cities = db.prepare("SELECT city, COUNT(*) n FROM properties WHERE status = 'Active' AND paused = 0 AND deleted_at IS NULL AND region = 'India' AND city <> '' GROUP BY city COLLATE NOCASE ORDER BY n DESC LIMIT 10").all();
    const q = `${sorry}Kis city mein? Neeche se chuniye ya city aur area likhiye, jaise: Baner, Pune`;
    return cities.length ? sendList(c.phone, q, "City chuniye", cities.map((r) => [`fc:${r.city}`, r.city])) : sendText(c.phone, q);
  }
  if (k === "kind") return sendList(c.phone, `${sorry}Kaisi property chahiye?`, "Property type", [...Object.entries(KINDS).map(([id, [label]]) => [`fk:${id}`, label]), ["fk:any", "Koi bhi"]]);
  if (k === "bhk") return sendList(c.phone, `${sorry}Kitne BHK?`, "BHK chuniye", BHK_ROWS("fb", true));
  const rent = c.data.f.purpose === "rent";
  return sendList(c.phone, `${sorry}Aapka budget${rent ? " (har mahine)" : ""}? Neeche se chuniye ya likhiye, jaise: ${rent ? "18k" : "65 lakh"}`, "Budget chuniye", [...BUDGET[rent ? "rent" : "sale"].map(([n, l]) => [`fm:${n}`, l]), ["fm:any", "Koi bhi budget"]]);
}

const describe = (f) => [f.purpose === "rent" ? "Rent" : f.purpose === "project" ? "Naya project" : f.purpose ? "Kharidna" : "", f.bhk != null ? (f.bhk === 0 ? "1 RK" : `${f.bhk} BHK`) : "", kindName(f) || (f.category === "land" ? "Plot" : ""), [f.locality, f.city].filter(Boolean).join(", "), f.maxPrice ? `${inr(f.maxPrice)} tak` : ""].filter(Boolean).join(", ");
const priceOf = (p) => (p.price ? `${inr(p.price)}${p.purpose === "rent" ? "/month" : ""}` : "Price on request");

async function results(c) {
  const f = c.data.f;
  const r = await smartSearch(c.data.q || "", f, { limit: 5 });
  const wants = describe(r.filters) || c.data.q || "Property";
  lead(c, r.filters.purpose === "rent" ? "renting" : "buying", `WhatsApp par search: ${wants}. ${r.total} property mili.`, r.filters.maxPrice ? `${inr(r.filters.maxPrice)} tak` : "");
  save(c, "found", { f: r.filters });
  if (!r.items.length) {
    return sendButtons(c.phone, `${wants}: abhi aisi property live nahi hai.\n\nAapki zaroorat humne note kar li hai. Sab listings: ${SITE()}/properties`, [["find", "Nayi search"], ["call", "Team se baat"], ["menu", "Menu"]]);
  }
  const near = r.relaxed ? "Bilkul waisi nahi mili, par yeh milti julti hain:\n\n" : "";
  return sendList(c.phone,
    `${near}${r.total} property mili (${wants}):\n\n${r.items.map(({ p }, i) => `${i + 1}. ${p.title}\n${priceOf(p)} | Trust ${p.trust_score}/100`).join("\n\n")}\n\nPhoto aur details ke liye neeche se chuniye.`,
    "Property dekhiye",
    [...r.items.map(({ p }, i) => [`x:${p.id}`, `${i + 1}. ${priceOf(p)}`, p.title]), ["find", "Nayi search"], ["call", "Team se baat"]]);
}

const live = (id) => db.prepare("SELECT * FROM properties WHERE id = ? AND region = 'India' AND status = 'Active' AND paused = 0 AND deleted_at IS NULL").get(id);
const GONE = "Yeh property ab available nahi hai.";

function show(c, p) {
  lead(c, p.purpose === "rent" ? "renting" : "buying", `WhatsApp par dekhi: ${p.title} (${priceOf(p)}) ${SITE()}/properties/${p.slug}`);
  const area = p.category === "land" ? p.plot_area : p.carpet_area || p.super_area;
  const api = (process.env.API_PUBLIC_URL || "").replace(/\/$/, "");
  return sendButtons(c.phone,
    [p.title, priceOf(p), area ? `${area} ${UNIT_LABEL[p.area_unit] || "sq ft"}` : "", [p.locality, p.city].filter(Boolean).join(", "), `Trust score ${p.trust_score}/100`, "", `Sab photos aur details:\n${SITE()}/properties/${p.slug}`, "", "Interested ya Visit dabane par aapka naam aur number owner/agent ko diya jayega. Visit se pehle koi paisa mat bhejiye."].filter((s, i) => s || i > 4).join("\n").slice(0, 1024),
    [[`i:${p.id}`, "Interested"], [`v:${p.id}`, "Visit karna hai"], ["find", "Aur property"]],
    api.startsWith("https://") && p.cover_url ? `${api}/api/public/india/properties/${p.slug}/share.jpg` : "");
}

function enquire(c, p, message) {
  const { lead: row, duplicate } = createListingLead({
    property: p, name: c.name || "WhatsApp user", email: "", phone: c.phone, message, source: "whatsapp_bot",
    buyerUserId: getUserByPhone(c.phone)?.id || null, region: "India", interest: p.purpose === "rent" ? "renting" : "buying", budget: "",
  });
  audit(null, "lead.enquiry", { entity: "lead", entityId: row.id, meta: { property: p.id, duplicate, by: "whatsapp" } });
}
function visitDays(c, p) {
  const day = (i) => new Date(Date.now() + 5.5 * 3600_000 + i * 864e5);
  return sendList(c.phone, `${p.title}\n\nKis din dekhna chahenge? Time owner/agent aapse baat karke tay karenge.`, "Din chuniye",
    [1, 2, 3, 4, 5, 6, 7].map((i) => [`d:${p.id}:${day(i).toISOString().slice(0, 10)}`, day(i).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })]));
}

// ------------------------------------------------ list a property

const areaKey = (l) => (l.category === "land" ? "plotArea" : "carpetArea");
function listMissing({ l, photos = [], done, who }, user) {
  if (!l.purpose) return "purpose";
  if (!l.type) return "kind";
  if (l.category === "residential" && l.bhk == null) return "bhk";
  if (!l.city) return "place";
  if (!l.locality) return "locality";
  if (!l.price) return "price";
  if (!l[areaKey(l)]) return "size";
  if (l.category === "residential" && !l.furnishing) return "furnishing";
  if (!photos.length || !done) return "photos";
  if (!user && !who) return "who";
  return "confirm";
}

function askList(c, again = false, note = "") {
  const user = getUserByPhone(c.phone);
  const { l, photos = [] } = c.data;
  const k = listMissing(c.data, user);
  const sorry = note ? `${note}\n\n` : again ? "Yeh samajh nahi aaya.\n\n" : "";
  const rent = l.purpose === "rent";
  save(c, "list");
  if (k === "purpose") return sendButtons(c.phone, `${sorry}Property free mein list hogi. Kya karna hai?\n\n(Band karne ke liye kabhi bhi "cancel" likhiye.)`, [["l:sale", "Bechna hai"], ["l:rent", "Rent par dena hai"]]);
  if (k === "kind") return sendList(c.phone, `${sorry}Property kaisi hai?`, "Property type", Object.entries(KINDS).map(([id, [label]]) => [`lk:${id}`, label]));
  if (k === "bhk") return sendList(c.phone, `${sorry}Kitne BHK hai?`, "BHK chuniye", BHK_ROWS("lb", false));
  if (k === "place") return sendText(c.phone, `${sorry}Property kahan hai? Area aur city likhiye, jaise: Baner, Pune`);
  if (k === "locality") return sendText(c.phone, `${sorry}${l.city} mein kaunsa area ya colony?`);
  if (k === "price") return sendText(c.phone, `${sorry}${rent ? "Mahine ka rent" : "Price"} aur size likhiye, jaise: ${rent ? "15000, 900 sqft" : l.category === "land" ? "40 lakh, 1500 sqft" : "65 lakh, 950 sqft"}`);
  if (k === "size") return sendText(c.phone, `${sorry}Size kitna hai? Jaise: ${l.category === "land" ? "1500 sqft, 2 guntha ya 1 acre" : "950 sqft"}`);
  if (k === "furnishing") return sendButtons(c.phone, `${sorry}Furniture kaisa hai?`, [["lf:full", "Fully furnished"], ["lf:semi", "Semi furnished"], ["lf:unfurnished", "Unfurnished"]]);
  if (k === "photos") {
    return sendButtons(c.phone, photos.length
      ? `${sorry}${photos.length} photo mil gayi. Aur photo bhejiye, ya sab ho gayi to neeche dabaiye.`
      : `${sorry}Ab property ki photos yahin bhejiye (kam se kam 1, 5 ya zyada achhi rahengi): bahar se, hall, kitchen, bedroom.\n\nSab bhejne ke baad "Photos ho gayi" dabaiye.`, [["done", "Photos ho gayi"]]);
  }
  if (k === "who") return sendText(c.phone, `${sorry}Aakhri baat: apna naam aur email likhiye, jaise: Rahul Sharma, rahul@gmail.com\n\nIsse aapka free account banega, jahan se listing badal sakte hain aur leads dekh sakte hain.`);
  const { v } = readFields({ ...l, region: "India" });
  const size = l[areaKey(l)];
  return sendButtons(c.phone,
    `${sorry}${v.title}\n\n${rent ? "Rent" : "Price"}: ${inr(l.price)}${rent ? "/month" : ""}\nSize: ${size} ${UNIT_LABEL[l.areaUnit] || "sq ft"}\nJagah: ${l.locality}, ${l.city}\nPhotos: ${photos.length}\nAccount: ${user ? `${user.name} (${maskEmail(user.email)})` : `${c.data.who.name} (${c.data.who.email})`}\n\nConfirm dabane par aap maante hain ki jaankari sahi hai aur aapko yeh property list karne ka haq hai, aur aap Terms aur Privacy Policy maante hain:\n${SITE()}/terms-of-service\n${SITE()}/privacy-policy`,
    [["ok", "Confirm"], ["edit", "Kuch badalna hai"], ["cancel", "Cancel"]]);
}

const EDIT = { kind: ["Type / BHK", ["purpose", "category", "type", "bhk", "carpetArea", "plotArea", "areaUnit", "furnishing"]], place: ["Jagah", ["city", "locality", "latitude", "longitude"]], price: ["Price aur size", ["price", "carpetArea", "plotArea", "areaUnit"]], photos: ["Photos", []], who: ["Naam / email", []] };

function listText(c, text) {
  const d = c.data;
  const l = d.l;
  const user = getUserByPhone(c.phone);
  const k = listMissing(d, user);
  const before = JSON.stringify(d);
  if (k === "purpose" || k === "kind" || k === "bhk") {
    const got = draftFromText(text);
    if (k === "bhk" && /^\s*\d\s*$/.test(text)) got.bhk = Number(text);
    if (k === "purpose" && /sale/i.test(text)) got.purpose = "sale";
    for (const [key, v] of Object.entries(got)) if (l[key] == null || l[key] === "") l[key] = v;
  } else if (k === "place" || k === "locality") {
    const p = readPlace(text);
    if (k === "locality") l.locality = p.locality || l.locality;
    else {
      // A single unknown word is taken as the area; the city is asked next.
      if (p.city) l.city = p.city;
      else if (d.askedCity && p.locality) l.city = p.locality;
      if (p.locality && !(d.askedCity && !p.city)) l.locality = p.locality;
      if (!l.city && l.locality) {
        d.askedCity = true;
        save(c, "list");
        return sendText(c.phone, `${l.locality} kis city mein hai?`);
      }
    }
  } else if (k === "price" || k === "size") {
    const size = readSize(text);
    if (size) Object.assign(l, { [areaKey(l)]: size.n, areaUnit: size.unit });
    if (k === "price") {
      const p = parseQuery(size ? size.rest : text);
      const price = p.maxPrice || p.minPrice;
      // A sale under 1 lakh is a missing word ("65" for 65 lakh), not a price.
      if (price && (l.purpose === "rent" ? price >= 500 : price >= 1e5)) l.price = price;
    } else if (!size && /^\s*\d[\d,.]*\s*$/.test(text)) {
      Object.assign(l, { [areaKey(l)]: Number(text.replace(/,/g, "")), areaUnit: "sqft" });
    }
  } else if (k === "furnishing") {
    const t = text.toLowerCase();
    l.furnishing = /un-?furn|nahi|khali/.test(t) ? "unfurnished" : /semi|thoda/.test(t) ? "semi" : /full|furnish/.test(t) ? "full" : undefined;
  } else if (k === "photos") {
    if (YES.test(text) || /photos? ho ga/i.test(text)) return listPhotosDone(c);
    return askList(c);
  } else if (k === "who") {
    const raw = /[^\s,;<>]+@[^\s,;<>]+/.exec(text)?.[0];
    const email = normalizeEmail(raw);
    if (!email) return askList(c, false, "Sahi email nahi mila.");
    if (getUserByEmail(email)) return askList(c, false, "Is email se pehle se account hai. Doosra email likhiye, ya us account mein login karke Profile mein yeh mobile number jodiye.");
    const name = cleanString(text.replace(raw, " ").replace(/[,;<>]|\b(name|naam|email|mail|mera|hai|is|my)\b/gi, " ").replace(/\s+/g, " "), 80) || c.name;
    if (!name || name.length < 2 || /\d{5,}/.test(name)) return askList(c, false, "Naam bhi likhiye.");
    d.who = { name, email };
  } else if (YES.test(text)) return publish(c);
  return askList(c, JSON.stringify(d) === before);
}

function listPhotosDone(c) {
  cancelLater(c.phone);
  if (!c.data.photos?.length) return askList(c, false, "Abhi koi photo nahi mili.");
  c.data.done = true;
  return askList(c);
}

async function addPhoto(c, file) {
  const d = c.data;
  d.photos ||= [];
  let problem = "";
  if (count(c.phone, "wa_photo") > DAY_PHOTOS || d.photos.length >= MEDIA_MAX.image) problem = `Ek property mein ${MEDIA_MAX.image} photo tak hi le sakte hain.`;
  else {
    try {
      const { buffer } = await media(file.id, 15e6);
      if (!isRasterImage(buffer)) throw new Error("not a photo");
      const { v } = readFields({ ...d.l, region: "India" });
      const saved = await saveAsWebp(buffer, { scope: "properties", ...(d.l.city ? listingImageName(v) : {}) });
      d.photos.push(saved.url);
    } catch (e) {
      console.error("WhatsApp photo failed:", e.message);
      problem = "Ek photo nahi khul payi. Use dobara bhejiye.";
    }
  }
  if (problem) d.problem = problem;
  save(c, "list");
  later(c.phone, () => {
    const now = load(c.phone);
    if (now.step !== "list") return;
    const note = now.data.problem || "";
    delete now.data.problem;
    return askList(now, false, note || (listMissing(now.data, getUserByPhone(now.phone)) === "photos" ? "" : `${now.data.photos.length} photo mil gayi.`));
  });
}

async function publish(c) {
  const d = c.data;
  let user = getUserByPhone(c.phone);
  if (listMissing(d, user) !== "confirm") return askList(c);
  if (user && user.status !== "active") return sendText(c.phone, `Is number ka account abhi band hai. Madad ke liye: ${SITE()}/contact-us`);
  const { v, errors } = readFields({ ...d.l, region: "India", contactPhone: c.phone, whatsappPhone: c.phone });
  if (Object.keys(errors).length) return sendButtons(c.phone, `Kuch details sahi nahi hain: ${Object.values(errors).join(" ")}`, [["edit", "Kuch badalna hai"], ["cancel", "Cancel"]]);
  const isNew = !user;
  if (isNew) {
    if (getUserByEmail(d.who.email)) {
      delete d.who;
      return askList(c, false, "Is email se pehle se account hai. Doosra email likhiye.");
    }
    // The message came from this number, so WhatsApp has proved it.
    user = createAccount({ name: d.who.name, email: d.who.email, phone: c.phone, passwordHash: "", accountType: "owner", phoneVerified: true, emailVerified: false });
    audit(null, "account.registered", { actorId: user.id, entity: "user", entityId: user.id, meta: { accountType: "owner", method: "whatsapp" } });
  }
  const roles = db.prepare("SELECT role FROM user_roles WHERE user_id = ?").all(user.id).map((r) => r.role);
  const agent = roles.some((r) => ["agent", "broker"].includes(r));
  if (!agent && !roles.includes("owner")) db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, 'owner')").run(user.id);
  const id = insertListing(v, { owner: user.id, listedBy: agent ? "agent" : "owner", createdBy: user.id });
  audit(null, "property.created", { actorId: user.id, entity: "property", entityId: id, meta: { by: "whatsapp" } });
  const photos = d.photos;
  save(c, "", {}); // a second tap on Confirm cannot post it twice
  const bad = replaceMedia(id, photos.map((url) => ({ kind: "image", url })));
  const missing = bad ? [bad] : submitForReview(id, user.id).missing;
  const p = db.prepare("SELECT title FROM properties WHERE id = ?").get(id);
  lead(c, "selling", `WhatsApp par property ${missing.length ? "ka draft banaya" : "upload ki (review baaki)"}: ${p.title}, ${inr(v.price)}`);
  if (missing.length) return sendText(c.phone, `Property save ho gayi, par yeh baaki hai: ${missing.join(", ")}.\n\nYahan poora kijiye: ${DASH()}/properties/${id}`);
  return sendButtons(c.phone,
    `Property upload ho gayi: ${p.title}\n\nHamari team check karke ise live karegi. Status, badlav aur leads yahan:\n${DASH()}/properties${isNew ? `\n\nPehli baar login ke liye apne email se password banaiye:\n${DASH()}/forgot-password` : ""}`,
    [["list", "Ek aur property"], ["menu", "Menu"]]);
}

function startList(c, l = {}) {
  dropPhotos(c);
  save(c, "list", { l });
  lead(c, "selling", "WhatsApp par property list karna shuru kiya.");
  return askList(c);
}
const startFind = (c, f = {}, q = "") => {
  if (c.step === "list") dropPhotos(c);
  save(c, "find", { f, skip: [], q });
  return askFind(c);
};

// ------------------------------------------------ buttons

function press(c, id) {
  const [k, a = "", b = ""] = id.split(":");
  const d = c.data;
  if (id === "menu") return menu(c);
  if (id === "find") return startFind(c);
  // A half-done upload is kept when "List my property" is tapped again.
  if (id === "list") return c.step === "list" ? askList(c) : startList(c);
  if (id === "more") return services(c);
  if (id === "call") {
    lead(c, "buying", "WhatsApp par call back maanga.");
    return sendText(c.phone, "Theek hai, hamari team aapko is number par contact karegi. Kuch batana ho to yahin likh dijiye.");
  }
  if (["x", "i", "v", "d"].includes(k)) {
    const p = live(a);
    if (!p) return sendButtons(c.phone, GONE, [["find", "Nayi search"], ["menu", "Menu"]]);
    if (k === "x") return show(c, p);
    if (k === "v") return visitDays(c, p);
    if (k === "d" && !/^20\d\d-\d\d-\d\d$/.test(b)) return visitDays(c, p);
    enquire(c, p, k === "d" ? `WhatsApp par visit maangi: ${b}.` : "WhatsApp par interest dikhaya.");
    return sendButtons(c.phone, `${k === "d" ? `Visit request (${b.split("-").reverse().join("-")}) bhej di.` : "Aapki request bhej di."} Owner/agent aapko is number par contact karenge.\n\n${p.title}\n\nProperty dekhne se pehle koi token ya advance mat dijiye.`, k === "d" ? [["find", "Aur property"], ["menu", "Menu"]] : [[`v:${p.id}`, "Visit karna hai"], ["find", "Aur property"]]);
  }
  if (["f", "fc", "fk", "fb", "fm"].includes(k)) {
    if (c.step !== "find") {
      if (c.step === "list") return askList(c);
      save(c, "find", { f: {}, skip: [] });
    }
    const { f, skip } = c.data;
    const any = a === "any";
    if (k === "f" && ["sale", "rent", "project"].includes(a)) f.purpose = a;
    if (k === "fc") f.city = a.slice(0, 80);
    if (k === "fk") any ? skip.push("kind") : Object.assign(f, KINDS[a]?.[1]);
    if (k === "fb") any ? skip.push("bhk") : (f.bhk = Number(a));
    if (k === "fm") any ? skip.push("budget") : (f.maxPrice = Number(a) || null);
    save(c, "find");
    return askFind(c);
  }
  if (c.step !== "list") return ["cancel", "edit", "ok", "done"].includes(k) || k.startsWith("l") || k === "e" ? menu(c) : undefined;
  if (k === "l" && ["sale", "rent"].includes(a)) d.l.purpose = a;
  if (k === "lk") Object.assign(d.l, KINDS[a]?.[1]);
  if (k === "lb" && /^\d$/.test(a)) d.l.bhk = Number(a);
  if (k === "lf" && ["full", "semi", "unfurnished"].includes(a)) d.l.furnishing = a;
  if (k === "done") return listPhotosDone(c);
  if (k === "ok") return publish(c);
  if (k === "cancel") return stop(c);
  if (k === "edit") {
    const user = getUserByPhone(c.phone);
    return sendList(c.phone, "Kya badalna hai?", "Chuniye", Object.entries(EDIT).filter(([e]) => e !== "who" || !user).map(([e, [label]]) => [`e:${e}`, label]));
  }
  if (k === "e" && EDIT[a]) {
    for (const key of EDIT[a][1]) delete d.l[key];
    if (a === "place") delete d.askedCity;
    if (a === "who") delete d.who;
    if (a === "photos") {
      dropPhotos(c);
      Object.assign(d, { photos: [], done: false });
    }
  }
  return askList(c);
}

function stop(c) {
  cancelLater(c.phone);
  if (c.step === "list") dropPhotos(c);
  save(c, "", {});
  return sendButtons(c.phone, "Theek hai, band kar diya. Kabhi bhi dobara shuru kar sakte hain.", [["list", "List my property"], ["find", "Find a property"]]);
}

// ------------------------------------------------ incoming

function findText(c, text) {
  const got = parseQuery(text);
  const inFlow = c.step === "find";
  const kind = kindOf(text);
  const f = Object.fromEntries(Object.entries({ ...got, ...(kind || {}) }).filter(([k, v]) => v !== "" && v != null && !["features", "sort"].includes(k)));
  if (!inFlow) {
    // "Nagpur 2BHK rent 15k" is a full request: answer it straight away.
    save(c, "find", { f, skip: [], q: text });
    if (f.city && Object.keys(f).length > 1) return results(c);
    if (!Object.keys(f).length) return text.trim().split(/\s+/).length >= 4 ? results(c) : menu(c);
    return askFind(c);
  }
  const { data } = c;
  const step = findMissing(data);
  if (step === "city" && !f.city) {
    const p = readPlace(text);
    if (p.city || p.locality) f.city = p.city || p.locality;
  }
  if (step === "bhk" && /^\s*\d\s*$/.test(text)) f.bhk = Number(text);
  if (/^\s*(any|koi bhi|kuch bhi|skip)\s*$/i.test(text) && ["kind", "bhk", "budget"].includes(step)) data.skip.push(step);
  else if (!Object.keys(f).length) return askFind(c, true);
  // A price typed for a purchase must not turn the search into a rental.
  if (data.f.purpose) delete f.purpose;
  Object.assign(data.f, f);
  save(c, "find");
  return askFind(c);
}

async function answer(msg, from) {
  const c = load(from);
  const photo = msg.type === "image" ? msg.image : msg.type === "document" && /^image\//.test(msg.document?.mime_type || "") ? msg.document : null;
  if (photo) {
    if (c.step === "list") return addPhoto(c, photo);
    return void later(from, () => sendButtons(from, "Photo mili. Kya aap property list karna chahte hain? Dabane ke baad photos dobara bhejni hongi.", [["list", "List my property"], ["find", "Find a property"]]));
  }
  if (msg.type === "interactive") return press(c, String(msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id || "").slice(0, 200));
  if (msg.type === "location" && c.step === "list" && Number.isFinite(msg.location?.latitude)) {
    Object.assign(c.data.l, { latitude: msg.location.latitude, longitude: msg.location.longitude });
    return askList(c, false, "Location mil gayi.");
  }
  let text = msg.text?.body || msg.button?.text || "";
  if (msg.type === "audio") {
    const a = await media(msg.audio?.id).catch(() => null);
    text = (a && (await transcribe(a.buffer, a.mime))) || "";
    if (!text) return sendText(from, "Voice note samajh nahi aaya. Kripya likh kar bhejiye, jaise: Nagpur 2BHK rent 15k");
  }
  text = text.trim().slice(0, 1000);
  if (!text) return c.step === "list" ? askList(c) : undefined;
  if (STOP.test(text)) return stop(c);
  if (MENU.test(text)) {
    if (c.step === "list") dropPhotos(c);
    return menu(c);
  }
  if (c.step === "list") return listText(c, text);
  if (wantsToList(text)) return startList(c, draftFromText(text));
  return findText(c, text);
}

export async function handleMessage(msg, name = "") {
  if (!msg?.id || !db.prepare("INSERT OR IGNORE INTO wa_messages (id) VALUES (?)").run(msg.id).changes) return; // Meta repeats deliveries
  const from = `+${String(msg.from).replace(/\D/g, "")}`;
  db.prepare(`INSERT INTO wa_contacts (phone, last_in_at, name) VALUES (?, ?, ?)
    ON CONFLICT(phone) DO UPDATE SET last_in_at = excluded.last_in_at, name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE name END`).run(from, new Date().toISOString(), cleanString(name, 80));
  const code = /VERIFY-(\d{6})\b/i.exec(msg.text?.body || "");
  if (code) return void finishPhoneCheck(from, code[1]); // no reply: the website shows the result
  if (["reaction", "unsupported", "system"].includes(msg.type)) return;
  const today = msg.type === "image" ? 1 : count(from, "wa");
  if (today > DAY_MESSAGES) return void (today === DAY_MESSAGES + 1 && (await sendText(from, `Aaj ke liye bahut messages ho gaye. Kal phir baat karte hain, ya website dekhiye: ${SITE()}`)));
  return enqueue(from, async () => {
    // Close to the monthly limit only chats already in a flow go on.
    if (waSent() >= waLimits().soft && !load(from).step) return void (count(from, "wa_full") === 1 && (await sendText(from, `Ghar dekhne ke liye: ${SITE()}/properties\nProperty list karne ke liye: ${DASH()}/properties/new`)));
    await answer(msg, from);
  });
}
