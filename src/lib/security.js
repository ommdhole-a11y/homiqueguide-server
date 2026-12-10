import crypto from "crypto";
import db from "../db.js";

export const isProduction = () => process.env.NODE_ENV === "production";

// ---------------------------------------------------------------- hashing

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

// Tokens and OTPs are stored only as keyed hashes, never in plain text.
export function hashSecret(value) {
  const key = process.env.JWT_SECRET || "dev-secret";
  return crypto.createHmac("sha256", key).update(String(value)).digest("hex");
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- client info

export function clientIp(req) {
  // nginx sets X-Forwarded-For; trust proxy is enabled in app.js.
  return String(req.ip || req.socket?.remoteAddress || "").slice(0, 64);
}

export function userAgent(req) {
  return String(req.headers["user-agent"] || "").slice(0, 300);
}

// ---------------------------------------------------------------- cookies

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function cookieOptions({ maxAgeMs } = {}) {
  const opts = {
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax",
    path: "/",
  };
  if (process.env.COOKIE_DOMAIN) opts.domain = process.env.COOKIE_DOMAIN;
  if (maxAgeMs) opts.maxAge = maxAgeMs;
  return opts;
}

// ---------------------------------------------------------------- rate limiting

// Fixed-window, in-memory limiter. The API runs as one PM2 process, so an
// in-process store is accurate; move to Redis if it is ever clustered.
const buckets = new Map();

export function hit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  return { allowed: b.count <= limit, retryAfter: Math.ceil((b.reset - now) / 1000) };
}

export function resetRateLimits() {
  buckets.clear();
}

setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
}, 60_000).unref();

// Our own servers (the Next.js sites render pages by calling this API) all
// share one IP, so they can skip the broad API limit. Set RATE_LIMIT_SKIP_IPS.
export function isTrustedServer(req) {
  const ip = clientIp(req).replace(/^::ffff:/, "");
  const list = ["127.0.0.1", "::1", ...(process.env.RATE_LIMIT_SKIP_IPS || "").split(",").map((s) => s.trim())];
  return list.filter(Boolean).includes(ip);
}

export function rateLimit({ name, limit, windowMs, key = (req) => clientIp(req), skip }) {
  return (req, res, next) => {
    if (skip?.(req)) return next();
    const r = hit(`${name}:${key(req)}`, limit, windowMs);
    if (!r.allowed) {
      res.setHeader("Retry-After", String(r.retryAfter));
      return res.status(429).json({ error: "Too many requests. Please try again in a little while." });
    }
    next();
  };
}

// ---------------------------------------------------------------- headers

export function securityHeaders(_req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  if (isProduction()) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

// Cookie-authenticated writes must carry a custom header. Browsers cannot add
// it cross-site without a CORS preflight, and CORS only allows our own sites.
export function requireClientHeader(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.headers["x-hq-client"] !== "1") {
    return res.status(403).json({ error: "Request blocked." });
  }
  next();
}

// ---------------------------------------------------------------- audit log

const insertAudit = db.prepare(
  "INSERT INTO audit_logs (actor_id, action, entity, entity_id, meta, ip) VALUES (?, ?, ?, ?, ?, ?)"
);

export function audit(req, action, { actorId, entity = "", entityId = "", meta = {} } = {}) {
  try {
    insertAudit.run(
      actorId ?? req?.account?.id ?? req?.user?.id ?? null,
      action,
      entity,
      String(entityId || ""),
      JSON.stringify(meta),
      req ? clientIp(req) : ""
    );
  } catch (e) {
    console.error("Audit log failed:", e.message);
  }
}
