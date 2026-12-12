// Search-friendly names and alt text for listing photos.
//
// A photo of a 3 BHK flat for sale in Baner, Pune is stored as
//   properties/pune/3-bhk-flat-for-sale-in-baner-pune-k7x2p9.webp
// and gets the alt text "3 BHK Flat for Sale in Baner, Pune" (plus the
// owner's caption, e.g. "Living room – 3 BHK Flat for Sale in Baner, Pune").
// Everything comes from the listing's own details, so names stay truthful.

const TYPE_WORD = {
  Apartment: "Flat",
  "Independent House": "Independent House",
  "Builder Floor": "Builder Floor",
  "Row House": "Row House",
  "Residential Plot": "Residential Plot",
  "Commercial Plot": "Commercial Plot",
  "Agricultural Land": "Agricultural Land",
  "Industrial Plot": "Industrial Plot",
};

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();

export function seoSlug(text, max = 70) {
  const s = String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length <= max) return s;
  return s.slice(0, max).replace(/-[^-]*$/, "") || s.slice(0, max);
}

// "3 BHK Flat for Sale in Baner, Pune" / "2 & 3 BHK Flats – New Project in Wakad, Pune"
export function listingPhrase(p) {
  const type = TYPE_WORD[p.type] || clean(p.type) || "Property";
  const place = [clean(p.locality), clean(p.city)].filter(Boolean).join(", ");
  const where = place ? ` in ${place}` : "";
  if (p.purpose === "project") {
    let configs = [];
    try {
      configs = Array.isArray(p.configurations) ? p.configurations : JSON.parse(p.configurations || "[]");
    } catch {
      configs = [];
    }
    const bhk = configs.filter((c) => /BHK$/.test(c)).map((c) => c.replace(/\s*BHK$/, ""));
    const units = bhk.length ? `${bhk.join(" & ")} BHK ${type === "Flat" ? "Flats" : type}` : type;
    return `${units} – New Project${where}`;
  }
  const size = p.category === "residential" && p.bhk != null ? (Number(p.bhk) === 0 ? "Studio " : `${p.bhk} BHK `) : "";
  const deal = p.purpose === "rent" ? "for Rent" : "for Sale";
  return `${size}${type} ${deal}${where}`;
}

const shortId6 = () => Array.from({ length: 6 }, () => "abcdefghijkmnpqrstuvwxyz23456789"[Math.floor(Math.random() * 32)]).join("");

// Storage folder and file name (without the .webp) for a new listing photo.
export function listingImageName(p, shortId = shortId6()) {
  const folder = seoSlug(p.city, 40) || "india";
  const base = seoSlug(listingPhrase(p).replace("–", " "), 70) || "property";
  return { folder, name: `${base}-${shortId}` };
}

const cut = (s, n = 125) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…`);

// Alt text for the i-th photo (0 = cover) or a floor plan of a listing.
export function imageAlt(p, { caption = "", index = 0, kind = "image" } = {}) {
  const phrase = listingPhrase(p);
  const c = clean(caption);
  if (kind === "floor_plan") return cut(`Floor plan${c ? ` – ${c}` : ""} of ${phrase}`);
  if (c) return cut(`${c} – ${phrase}`);
  return cut(index === 0 ? phrase : `${phrase} – photo ${index + 1}`);
}
