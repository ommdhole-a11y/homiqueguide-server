// Removes personal identifiers before any text leaves our server.
const RULES = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)*/g, "[EMAIL]"],
  [/\b[A-Z]{5}\s?\d{4}\s?[A-Z]\b/gi, "[PAN]"],
  [/(?<!\d)\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, "[AADHAAR]"],
  [/(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, "[PHONE]"],
  [/(?<!\d)[6-9]\d{2}[\s-]\d{3}[\s-]\d{4}(?!\d)/g, "[PHONE]"],
];
// Devanagari digits read as ordinary ones, so "९८७६…" is caught too.
const latinDigits = (s) => s.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));

export function maskPII(text) {
  let s = latinDigits(String(text ?? ""));
  for (const [re, tag] of RULES) s = s.replace(re, tag);
  return s;
}
