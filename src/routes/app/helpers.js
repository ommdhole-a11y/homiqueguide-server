// Small helpers shared by the dashboard (/api/app) routes.
import { cleanString } from "../../lib/validate.js";

export const fail = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
export const notFound = (res, what = "Item") => fail(res, 404, `${what} not found.`);

export const str = (v, max = 200) => cleanString(v, max);
export const text = (v, max = 5000) =>
  String(v ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);

// Number or null; rejects negatives and nonsense.
export function num(v, { min = 0, max = 1e13, int = false } = {}) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return int ? Math.round(n) : n;
}

export function isoOrNull(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

export const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);

export function page(req, max = 100) {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), max);
  const pageNo = Math.max(parseInt(req.query.page, 10) || 1, 1);
  return { limit, offset: (pageNo - 1) * limit, page: pageNo };
}

export function parseJson(s, fallback) {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}
