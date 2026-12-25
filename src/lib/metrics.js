// One JSON log line for every slow or failed API request, and the response times
// behind GET /api/admin/metrics. Kept in memory: numbers restart with the API.
import { randomUUID } from "crypto";

const KEEP = 500; // latest timings per route
const SLOW_MS = 1000;
const routes = new Map();
const started = Date.now();

export const logLine = (level, message, fields = {}) =>
  console[level === "error" ? "error" : "log"](JSON.stringify({ time: new Date().toISOString(), level, message, ...fields }));

export function percentile(values, p) {
  if (!values.length) return 0;
  const v = [...values].sort((a, b) => a - b);
  return v[Math.max(0, Math.ceil((p / 100) * v.length) - 1)];
}

// The route pattern, never the address itself: addresses can hold names and tokens.
const routeOf = (req) => (req.route ? `${req.method} ${req.baseUrl}${req.route.path}` : `${req.method} (no route)`);

export function requestMetrics(req, res, next) {
  const t0 = process.hrtime.bigint();
  req.id = randomUUID();
  res.setHeader("X-Request-Id", req.id);
  res.on("finish", () => {
    const ms = Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
    const route = routeOf(req);
    const r = routes.get(route) || { count: 0, errors: 0, times: [] };
    r.count += 1;
    if (res.statusCode >= 500) r.errors += 1;
    r.times[(r.count - 1) % KEEP] = ms;
    routes.set(route, r);
    if (process.env.NODE_ENV === "test") return;
    if (res.statusCode >= 500 || ms >= SLOW_MS) logLine(res.statusCode >= 500 ? "error" : "warn", "request", { id: req.id, route, status: res.statusCode, ms });
  });
  next();
}

export function metrics() {
  const all = [...routes.entries()].map(([route, r]) => ({ route, requests: r.count, errors: r.errors, p50: percentile(r.times, 50), p95: percentile(r.times, 95), max: Math.max(...r.times) }));
  const times = [...routes.values()].flatMap((r) => r.times);
  return {
    since: new Date(started).toISOString(),
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
    requests: all.reduce((n, r) => n + r.requests, 0),
    errors: all.reduce((n, r) => n + r.errors, 0),
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    routes: all.sort((a, b) => b.p95 - a.p95).slice(0, 50),
  };
}
