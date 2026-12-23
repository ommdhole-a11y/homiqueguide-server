// Free AI providers, all through their OpenAI-compatible endpoints, so one
// client covers them. A provider without its key is skipped. Model names can be
// changed by env when a free model is retired.
//
// Checked 22 Dec 2026: Gemini, Groq and OpenRouter ":free" need only a key;
// Gemini's free tier may use what is sent to improve Google's products, so
// nothing private goes to any of them (see router.js).

const env = (k) => (process.env[k] || "").trim();
const list = (k, d) => (env(k) || d).split(",").map((s) => s.trim()).filter(Boolean);

export const PROVIDERS = {
  gemini: () => env("GEMINI_API_KEY") && {
    url: "https://generativelanguage.googleapis.com/v1beta/openai", key: env("GEMINI_API_KEY"),
    models: list("GEMINI_MODEL", "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3-flash-preview"), embed: env("GEMINI_EMBED_MODEL") || "gemini-embedding-001",
  },
  groq: () => env("GROQ_API_KEY") && {
    url: "https://api.groq.com/openai/v1", key: env("GROQ_API_KEY"), models: list("GROQ_MODEL", "openai/gpt-oss-120b,openai/gpt-oss-20b"), whisper: env("GROQ_WHISPER_MODEL") || "whisper-large-v3-turbo",
  },
  openrouter: () => env("OPENROUTER_API_KEY") && {
    url: "https://openrouter.ai/api/v1", key: env("OPENROUTER_API_KEY"),
    // Only ":free" models are ever called, whatever the env says.
    models: list("OPENROUTER_MODEL", "google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free").filter((m) => m.endsWith(":free")),
  },
  workersai: () => env("CF_ACCOUNT_ID") && env("CF_AI_TOKEN") && {
    url: `https://api.cloudflare.com/client/v4/accounts/${env("CF_ACCOUNT_ID")}/ai/v1`, key: env("CF_AI_TOKEN"), models: list("CF_AI_MODEL", "@cf/openai/gpt-oss-20b"),
  },
  // Self-hosted: nothing leaves our server.
  ollama: () => env("OLLAMA_URL") && { url: `${env("OLLAMA_URL").replace(/\/$/, "")}/v1`, key: "ollama", models: list("OLLAMA_MODEL", "gemma3:4b"), slow: true },
};

async function post(p, path, body, ms) {
  const r = await fetch(`${p.url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status, retry: Number(r.headers.get("retry-after")) || 0 });
  return r.json();
}

export async function chatCall(p, model, { messages, maxTokens, json, tools, ms }) {
  const out = await post(p, "/chat/completions", {
    // gpt-oss thinks first and that counts as output: keep it short and leave room for it.
    model, messages, max_tokens: maxTokens + (model.includes("gpt-oss") ? 500 : 0), temperature: 0.3,
    ...(model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
    ...(json ? { response_format: { type: "json_object" } } : {}),
    ...(tools ? { tools, tool_choice: "auto" } : {}),
  }, p.slow ? 90_000 : ms || 20_000);
  const m = out.choices?.[0]?.message;
  if (!m || (!m.content && !m.tool_calls?.length)) throw new Error("Empty answer");
  return { message: m, tokens: out.usage?.total_tokens || 0 };
}

export async function embedCall(p, inputs) {
  const out = await post(p, "/embeddings", { model: p.embed, input: inputs, dimensions: 768 }, 20_000);
  return { vectors: out.data.map((d) => d.embedding), tokens: out.usage?.total_tokens || 0 };
}

export async function transcribeCall(p, buffer, mime) {
  const fd = new FormData();
  fd.append("model", p.whisper);
  fd.append("file", new Blob([buffer], { type: mime }), mime.includes("ogg") ? "voice.ogg" : "voice.m4a");
  const r = await fetch(`${p.url}/audio/transcriptions`, { method: "POST", headers: { Authorization: `Bearer ${p.key}` }, body: fd, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()).text || "";
}
