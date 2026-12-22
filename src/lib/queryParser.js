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

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
let placeCache = { at: 0, rows: [] };
function livePlaces() {
  if (Date.now() - placeCache.at > 60_000 || process.env.NODE_ENV === "test") {
    placeCache = { at: Date.now(), rows: db.prepare("SELECT DISTINCT city, locality FROM properties WHERE status = 'Active' AND paused = 0 AND deleted_at IS NULL AND region = 'India'").all() };
  }
  return placeCache.rows;
}

export function parseQuery(input) {
  let s = ` ${String(input || "").toLowerCase().slice(0, 300)} `.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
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
