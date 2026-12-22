// "Nagpur mein 30 lakh tak 2BHK, school ke paas" -> filters. Rules only, in
// English, Hinglish and Hindi, so search works with every AI provider down.
import db from "../db.js";

const HI = [
  [/लाख/g, " lakh "], [/करोड़|करोड|करोड़/g, " crore "], [/हज़ार|हजार/g, " hazar "], [/तक/g, " tak "], [/में|मे/g, " mein "],
  [/किराये|किराए|किराया|भाड़े|भाड्याने/g, " rent "], [/बेचना|बिक्री/g, " sale "], [/खरीदना|खरीद|ख़रीदना/g, " buy "],
  [/बीएचके|बी एच के/g, " bhk "], [/एक बेडरूम/g, " 1 bhk "], [/दो बेडरूम/g, " 2 bhk "], [/तीन बेडरूम/g, " 3 bhk "], [/फ्लैट|फ़्लैट/g, " flat "], [/मकान|घर/g, " house "], [/प्लॉट|ज़मीन|जमीन/g, " plot "], [/दुकान/g, " shop "], [/ऑफिस|दफ्तर/g, " office "],
  [/स्कूल/g, " school "], [/अस्पताल/g, " hospital "], [/मेट्रो/g, " metro "], [/पार्किंग/g, " parking "], [/के पास|पास/g, " near "], [/सस्ता|सस्ते|सस्ती/g, " cheap "],
  [/मुंबई/g, " mumbai "], [/दिल्ली/g, " delhi "], [/बेंगलुरु|बैंगलोर|बंगलौर/g, " bangalore "], [/पुणे/g, " pune "], [/हैदराबाद/g, " hyderabad "], [/चेन्नई/g, " chennai "], [/कोलकाता/g, " kolkata "], [/नागपुर/g, " nagpur "], [/अहमदाबाद/g, " ahmedabad "], [/कोयंबटूर/g, " coimbatore "],
];
const CITIES = { mumbai: "Mumbai", bombay: "Mumbai", delhi: "Delhi", bangalore: "Bangalore", bengaluru: "Bangalore", pune: "Pune", hyderabad: "Hyderabad", chennai: "Chennai", kolkata: "Kolkata", calcutta: "Kolkata", nagpur: "Nagpur", ahmedabad: "Ahmedabad", coimbatore: "Coimbatore", noida: "Noida", gurgaon: "Gurugram", gurugram: "Gurugram", thane: "Thane", "navi mumbai": "Navi Mumbai", nashik: "Nashik", nasik: "Nashik", aurangabad: "Aurangabad", solapur: "Solapur", kolhapur: "Kolhapur", lucknow: "Lucknow", kanpur: "Kanpur", varanasi: "Varanasi", ghaziabad: "Ghaziabad", faridabad: "Faridabad", jaipur: "Jaipur", udaipur: "Udaipur", jodhpur: "Jodhpur", indore: "Indore", bhopal: "Bhopal", raipur: "Raipur", surat: "Surat", vadodara: "Vadodara", rajkot: "Rajkot", kochi: "Kochi", cochin: "Kochi", mysore: "Mysuru", mysuru: "Mysuru", mangalore: "Mangaluru", madurai: "Madurai", visakhapatnam: "Visakhapatnam", vizag: "Visakhapatnam", vijayawada: "Vijayawada", chandigarh: "Chandigarh", mohali: "Mohali", ludhiana: "Ludhiana", amritsar: "Amritsar", dehradun: "Dehradun", patna: "Patna", ranchi: "Ranchi", bhubaneswar: "Bhubaneswar", guwahati: "Guwahati", goa: "Goa" };
export const CITY_ALIASES = [["Bangalore", "Bengaluru"], ["Delhi", "New Delhi", "Delhi NCR"], ["Gurugram", "Gurgaon"]];
export const sameCity = (city) => CITY_ALIASES.find((g) => g.some((c) => c.toLowerCase() === String(city).toLowerCase())) || [city];

const UNIT = { k: 1e3, hazar: 1e3, hazaar: 1e3, thousand: 1e3, l: 1e5, lac: 1e5, lacs: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7, crores: 1e7, karod: 1e7 };
const NUM = "(?:rs\\.?|₹)?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|hazaa?r|thousand|lacs?|lakhs?|l|crores?|cr|karod)?\\b";
const FEATURES = { school: /school/, hospital: /hospital|clinic/, metro: /metro/, park: /\bparks?\b|garden/, parking: /parking/, lift: /\blift\b|elevator/, gym: /\bgym\b/, balcony: /balcon/, security: /security|gated|cctv/, market: /market|mall/ };

// Common spellings from phones: "20 lack 1250sqft", "2 bkh falt banglore".
const SQFT = "(?:sq(?:uare|ure|uer|are)?\\.?\\s*-?\\s*f(?:ee|oo|ei|i|e|u)?t+s?|sqfit|sft|feet|foot|fit|sqf|sq(?!\\.?\\s*[-.]?\\s*(?:m|y|k)))";
const TYPOS = [
  [/(\d)\s*(?:la+[ck]?[ckhq]*[se]?|lkhs?|lk)\b/gi, "$1 lakh"],
  [/(\d)\s*(?:k?[ck]a?r+o+[rd]e?s?|crores?|cror+e?s?|crr|koti)\b/gi, "$1 crore"],
  [/(\d)\s*(?:ha[jz]+a*r+|hzr|hjr|thou?sa?nd?s?)\b/gi, "$1 thousand"],
  [new RegExp("(\\d)\\s*" + SQFT + "\\b\\.?(?!\\s*(?:wide|road|rasta))", "gi"), "$1 sq ft"],
  [/(\d)\s*(?:bkh|bhkk|bhk's|bhks|b h k|bhl)\b/gi, "$1 bhk"],
  [/\b(?:fla+t+e?s?|falts?|flt|fleats?|fla+tt?)\b/gi, "flat"], [/\b(?:app?art?e?ments?|apartmnt|aprtment|appt)\b/gi, "apartment"],
  [/\b(?:plo+tt?e?s?|plat|polt|ploat)\b/gi, "plot"], [/\b(?:bunglows?|banglows?|bungalo|bangalow)\b/gi, "bungalow"], [/\bvil+a+s?\b/gi, "villa"],
  [/\b(?:off?ice?s?|offce|offis)\b/gi, "office"], [/\b(?:duka+n|dukk?a+n|shopp?s?)\b/gi, "shop"],
  [/\b(?:kira+ya+|karaya|kiraye?|rentt|rant)\b/gi, "kiraye"], [/\b(?:b[ea]ch?a?na|becna)\b/gi, "bechna"],
];
const CITY_ALT = { dilli: "delhi", benglore: "bangalore", bangluru: "bangalore", bengluru: "bangalore", blr: "bangalore", hydrabad: "hyderabad", hyd: "hyderabad", ahmdabad: "ahmedabad", amdavad: "ahmedabad", gurugaon: "gurgaon", vadodra: "vadodara", baroda: "vadodara", allahabad: "", banaras: "varanasi", trivandrum: "" };
const VOWEL = /^[aeiou]$/;
// One slip of the finger: a letter missing or extra, two swapped, or a wrong
// vowel. A changed consonant is another town (Rampur is not Raipur).
function slip(a, b) {
  if (a === b || a[0] !== b[0] || a.length < 5 || b.length < 5) return false;
  if (a.length === b.length) {
    const d = [...a].flatMap((c, i) => (c === b[i] ? [] : [i]));
    return (d.length === 1 && VOWEL.test(a[d[0]]) && VOWEL.test(b[d[0]])) || (d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]]);
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.length === short.length + 1 && [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}
export function fixSpelling(input) {
  let s = String(input || "").slice(0, 1000);
  for (const [re, to] of TYPOS) s = s.replace(re, to);
  const known = Object.keys(CITIES);
  if (known.some((c) => new RegExp("\\b" + c + "\\b", "i").test(s))) return s;
  return s.replace(/[a-z]{3,}/gi, (w) => {
    const l = w.toLowerCase();
    return CITY_ALT[l] || known.find((c) => slip(l, c)) || w;
  });
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
let placeCache = { at: 0, rows: [] };
function livePlaces() {
  if (Date.now() - placeCache.at > 60_000 || process.env.NODE_ENV === "test") {
    placeCache = { at: Date.now(), rows: db.prepare("SELECT DISTINCT city, locality FROM properties WHERE status = 'Active' AND paused = 0 AND deleted_at IS NULL AND region = 'India'").all() };
  }
  return placeCache.rows;
}

export function parseQuery(input) {
  let s = ` ${fixSpelling(input).toLowerCase().slice(0, 300)} `.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
  for (const [re, to] of HI) s = s.replace(re, to);
  s = s.replace(/\s+/g, " ");
  const f = { city: "", locality: "", purpose: "", category: "", type: "", bhk: null, minPrice: null, maxPrice: null, furnishing: "", features: [], sort: "" };

  const bhk = /(\d)\s*(?:\.5)?\s*-?\s*(?:bhk|bed(?:room)?s?\b|b\.h\.k)/.exec(s);
  if (bhk) f.bhk = Number(bhk[1]);
  else if (/\b1\s*rk\b|studio/.test(s)) f.bhk = 0;

  if (/\brent(al|ed)?\b|kiray|kiraay|\blease\b|bhade|per month|\/month/.test(s)) f.purpose = "rent";
  else if (/new launch|new project|under construction|\bprojects?\b/.test(s)) f.purpose = "project";
  else if (/\bbuy\b|\bsale\b|khareed|kharid|purchase|resale/.test(s)) f.purpose = "sale";

  if (/\bplots?\b|zameen|jameen|\bland\b|farm/.test(s)) f.category = "land";
  else if (/\boffices?\b|\bshops?\b|dukaan|dukan|showroom|warehouse|godown|commercial/.test(s)) {
    f.category = "commercial";
    f.type = /office/.test(s) ? "Office" : /shop|duka+n/.test(s) ? "Shop" : /showroom/.test(s) ? "Showroom" : /warehouse|godown/.test(s) ? "Warehouse" : "";
  } else {
    if (/\bflats?\b|apartment/.test(s)) f.type = "Apartment";
    else if (/\bvillas?\b|bungalow/.test(s)) f.type = "Villa";
    if (f.type || f.bhk != null) f.category = "residential";
  }
  if (/un-?furnished/.test(s)) f.furnishing = "unfurnished";
  else if (/semi/.test(s)) f.furnishing = "semi";
  else if (/furnished/.test(s)) f.furnishing = "full";

  // Money. Sizes ("900 sq ft") and BHK counts are taken out first.
  const m = s.replace(/\d[\d,.]*\s*(?:sq\.?\s*(?:ft|feet|m)|sqft|bhk|bed\w*|km|min\w*)/g, " ");
  const val = (n, u, fallback) => Number(n.replace(/,/g, "")) * (UNIT[u] || UNIT[fallback] || 1);
  const range = new RegExp(`${NUM}\\s*(?:-|–|to|se|and)\\s*${NUM}`).exec(m);
  if (range && (range[2] || range[4])) {
    f.minPrice = val(range[1], range[2], range[4]);
    f.maxPrice = val(range[3], range[4], range[2]);
  } else {
    for (const hit of m.matchAll(new RegExp(NUM, "g"))) {
      const v = val(hit[1], hit[2]);
      if (!hit[2] && v < 1000) continue;
      const before = m.slice(Math.max(0, hit.index - 14), hit.index);
      const after = m.slice(hit.index + hit[0].length, hit.index + hit[0].length + 14);
      if (/above|over|min|from|more than/.test(before) || /^\s*(se (upar|zyada|jyada)|\+|plus)/.test(after)) f.minPrice = v;
      else f.maxPrice = v;
      break;
    }
  }
  // "30k tak" with no purpose can only be a monthly rent.
  if (!f.purpose && f.maxPrice && f.maxPrice < 200_000) f.purpose = "rent";
  // and "40 lakh tak" for a home or land can only be a purchase.
  if (!f.purpose && f.category !== "commercial" && Math.max(f.maxPrice || 0, f.minPrice || 0) >= 1_000_000) f.purpose = "sale";

  for (const [name, re] of Object.entries(FEATURES)) if (re.test(s)) f.features.push(name);
  if (/cheap|sasta|saste|sasti|lowest/.test(s)) f.sort = "price";

  // Places: localities of live listings first (longest name wins), then cities.
  const has = (w) => w && w.length > 2 && new RegExp(`(^|[^a-z])${esc(w.toLowerCase())}([^a-z]|$)`).test(s);
  const loc = livePlaces().filter((p) => has(p.locality)).sort((a, b) => b.locality.length - a.locality.length);
  const cityWord = Object.keys(CITIES).filter(has).sort((a, b) => b.length - a.length)[0];
  f.city = cityWord ? CITIES[cityWord] : livePlaces().find((p) => has(p.city))?.city || "";
  const pick = loc.find((p) => !f.city || sameCity(f.city).some((c) => c.toLowerCase() === p.city.toLowerCase()));
  if (pick) {
    f.locality = pick.locality;
    f.city ||= pick.city;
  }
  return f;
}
