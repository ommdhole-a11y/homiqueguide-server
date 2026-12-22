// Every AI call goes through here: free providers in turn, answers cached,
// usage counted, personal data masked. Callers must work when this returns
// null ("AI is busy"), so no feature depends on it.
import crypto from "crypto";
import db from "../../db.js";
import { PROVIDERS, chatCall, embedCall, transcribeCall } from "./providers.js";
import { maskPII } from "./mask.js";

const PUBLIC_CHAIN = ["gemini", "groq", "openrouter", "workersai", "ollama"];
// private: only our own server, unless the user agreed to a cloud model.
export const TASKS = {
  chat: { maxTokens: 700, cache: false },
  search: { maxTokens: 250, json: true },
  whatsapp: { maxTokens: 300, json: true },
  photos: { maxTokens: 150, json: true, cache: false, sees: true }, // only Gemini here can look at pictures
  describe: { maxTokens: 700, json: true },
  scam: { maxTokens: 60, json: true },
  moderate: { maxTokens: 120, json: true },
  locality: { maxTokens: 300 },
  explain: { maxTokens: 300 },
  project_qa: { maxTokens: 350 },
  document: { maxTokens: 800, private: true, cache: false },
};
const CACHE_DAYS = 30;
const COOL_MS = 60_000;
const cooling = new Map(); // provider, or "provider model" -> time it may be tried again
const resting = (k) => (cooling.get(k) || 0) > Date.now();

const today = () => new Date().toISOString().slice(0, 10);
const count = (provider, task, ok, tokens = 0) =>
  db.prepare(
    `INSERT INTO ai_usage (day, provider, task, calls, failures, tokens) VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(day, provider, task) DO UPDATE SET calls = calls + 1, failures = failures + excluded.failures, tokens = tokens + excluded.tokens`
  ).run(today(), provider, task, ok ? 0 : 1, tokens);

export const aiAvailable = (task = "chat", { cloudOk = false } = {}) =>
  (TASKS[task].private && !cloudOk ? ["ollama"] : PUBLIC_CHAIN).some((n) => PROVIDERS[n]());
export const resetAi = () => cooling.clear();

const maskMessage = (m) => (typeof m.content === "string" ? { ...m, content: maskPII(m.content) } : m);

// Returns { text, json, message, provider, cached } or null.
export async function run(task, messages, { tools, cloudOk = false, ms, again = false } = {}) {
  const t = TASKS[task];
  if (!t) throw new Error(`Unknown AI task ${task}`);
  const chain = t.private && !cloudOk ? ["ollama"] : t.sees ? ["gemini"] : PUBLIC_CHAIN;
  const safe = messages.map(maskMessage);
  const cacheable = t.cache !== false && !tools;
  const hash = crypto.createHash("sha256").update(JSON.stringify([task, safe])).digest("hex");
  if (cacheable) {
    const hit = db.prepare(`SELECT model, response FROM ai_cache WHERE hash = ? AND created_at > datetime('now', '-${CACHE_DAYS} days')`).get(hash);
    if (hit) {
      count("cache", task, true);
      return { ...shape(t, { content: hit.response }), provider: hit.model, cached: true };
    }
  }
  let soon = 0; // the shortest wait a busy free model asked for
  for (const name of chain) {
    const p = PROVIDERS[name]();
    if (!p || resting(name)) continue;
    for (const model of p.models) {
      if (resting(`${name} ${model}`)) continue;
      try {
        const { message, tokens } = await chatCall(p, model, { messages: safe, maxTokens: t.maxTokens, json: t.json, tools, ms });
        const out = shape(t, message);
        if (t.json && !out.json) throw new Error("Not JSON");
        count(name, task, true, tokens);
        if (cacheable) db.prepare("INSERT OR REPLACE INTO ai_cache (hash, task, model, response) VALUES (?, ?, ?, ?)").run(hash, task, name, message.content);
        return { ...out, provider: name, cached: false };
      } catch (e) {
        count(name, task, false);
        // Bad key or the whole provider is out: skip its other models too.
        if ([401, 403].includes(e.status)) {
          cooling.set(name, Date.now() + 10 * COOL_MS);
          break;
        }
        // 400: this one answer went wrong (a malformed tool call), not the provider.
        // 429: the free limit is per minute and per model, so a short rest is
        // enough. A model that hangs would keep people waiting: longer rest.
        if (e.status !== 400) cooling.set(`${name} ${model}`, Date.now() + (e.status === 429 ? (e.retry ? Math.min(e.retry, 600) * 1000 : COOL_MS / 4) : e.name === "TimeoutError" ? 3 * COOL_MS : COOL_MS));
        if (e.status === 429 && e.retry) soon = Math.min(soon || 1e9, e.retry);
        // Someone is waiting in a chat: a slow provider gets one chance, not one per model.
        if (ms && e.name === "TimeoutError") break;
      }
    }
  }
  // In a chat, a few seconds more is better than no answer. Once only.
  if (ms && !again && soon && soon <= 9) {
    await new Promise((r) => setTimeout(r, soon * 1000 + 300));
    return run(task, messages, { tools, cloudOk, ms, again: true });
  }
  return null;
}

function shape(t, message) {
  let text = String(message.content || "").trim();
  // Shown as plain text (and read aloud), so markdown marks would be visible.
  if (!t.json) text = text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,4} +/gm, "").replace(/^\* +/gm, "- ");
  let json = null;
  if (t.json) {
    try {
      const v = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
      json = v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch {
      json = null;
    }
  }
  return { text, json, message };
}

// Float32 vectors, or null when no embedding provider is set up.
export async function embed(texts) {
  const p = PROVIDERS.gemini();
  if (!p || (cooling.get("embed") || 0) > Date.now()) return null;
  try {
    const { vectors, tokens } = await embedCall(p, texts.map(maskPII));
    count("gemini", "embed", true, tokens);
    return vectors.map((v) => Float32Array.from(v));
  } catch {
    count("gemini", "embed", false);
    cooling.set("embed", Date.now() + COOL_MS);
    return null;
  }
}
export const toBlob = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
export const fromBlob = (b) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return x && y ? d / Math.sqrt(x * y) : 0;
}

export async function transcribe(buffer, mime) {
  const p = PROVIDERS.groq();
  if (!p) return null;
  try {
    const text = await transcribeCall(p, buffer, mime);
    count("groq", "transcribe", true);
    return text;
  } catch {
    count("groq", "transcribe", false);
    return null;
  }
}

// Daily allowance per person, kept in the database so a restart does not reset it.
export function takeDaily(kind, who, limit) {
  const row = db.prepare(
    "INSERT INTO usage_limits (day, who, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, who, kind) DO UPDATE SET n = n + 1 RETURNING n"
  ).get(today(), String(who), kind);
  return { allowed: row.n <= limit, left: Math.max(0, limit - row.n) };
}
