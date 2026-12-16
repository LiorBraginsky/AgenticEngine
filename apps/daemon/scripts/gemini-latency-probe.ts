/**
 * gemini-latency-probe — where does a Gemini call spend its time? (Phase 2 S2d diagnosis)
 *
 * Runs a tiny prompt through several request shapes and prints, per shape: time to response
 * headers, time to the first stream chunk, chunk count, text length, thinking tokens, finish
 * reason and total time. Prints NO prompt or reply text and never the key (read from the
 * Keychain account GOOGLE_API_KEY, sent only as a request header).
 *
 *   bun run apps/daemon/scripts/gemini-latency-probe.ts
 */
import { resolveSecret } from "../domains/secrets/cloud-secrets.js";
import { createGoogleModelClient } from "../domains/models/adapters/google.js";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const PER_CASE_TIMEOUT_MS = 90_000;
const PROMPT = "Say hello in one short sentence.";

interface Case {
  label: string;
  model: string;
  stream: boolean;
  thinkingLevel?: string;
}

const CASES: Case[] = [
  { label: "3.8-flash stream, thinking low (our setting)", model: "gemini-3.8-flash", stream: true, thinkingLevel: "low" },
  { label: "3.8-flash NON-stream, thinking low", model: "gemini-3.8-flash", stream: false, thinkingLevel: "low" },
  { label: "3.8-flash stream, model default thinking", model: "gemini-3.8-flash", stream: true },
  { label: "3.5-flash-lite stream, thinking minimal", model: "gemini-3.5-flash-lite", stream: true, thinkingLevel: "minimal" },
  { label: "4-hydrogen stream, thinking low", model: "gemini-4-hydrogen", stream: true, thinkingLevel: "low" },
];

type Usage = { thoughtsTokenCount?: number; candidatesTokenCount?: number };
type Chunk = { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>; usageMetadata?: Usage };

async function runRaw(c: Case, key: string): Promise<string> {
  const t0 = performance.now();
  const ms = (): string => `${Math.round(performance.now() - t0)}ms`;
  const url = `${BASE}/${c.model}:${c.stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  const body = {
    contents: [{ role: "user", parts: [{ text: PROMPT }] }],
    generationConfig: { maxOutputTokens: 2560, ...(c.thinkingLevel ? { thinkingConfig: { thinkingLevel: c.thinkingLevel } } : {}) },
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PER_CASE_TIMEOUT_MS),
  });
  const headersAt = ms();
  if (!res.ok) return `HTTP ${res.status} after ${headersAt} (retry-after=${res.headers.get("retry-after") ?? "-"})`;
  let firstChunkAt = "-";
  let chunks = 0;
  let textLen = 0;
  let usage: Usage = {};
  let finish = "-";
  const take = (j: Chunk): void => {
    chunks++;
    if (firstChunkAt === "-") firstChunkAt = ms();
    for (const cand of j.candidates ?? []) {
      for (const p of cand.content?.parts ?? []) textLen += p.text?.length ?? 0;
      if (cand.finishReason) finish = cand.finishReason;
    }
    if (j.usageMetadata) usage = j.usageMetadata;
  };
  if (!c.stream) {
    take((await res.json()) as Chunk);
  } else {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line.startsWith("data:")) take(JSON.parse(line.slice(5)) as Chunk);
      }
    }
  }
  return `headers ${headersAt}, first chunk ${firstChunkAt}, chunks ${chunks}, text ${textLen} chars, thinking ${usage.thoughtsTokenCount ?? 0} tok, output ${usage.candidatesTokenCount ?? 0} tok, finish ${finish}, total ${ms()}`;
}

async function runAdapter(): Promise<string> {
  const t0 = performance.now();
  const ms = (): string => `${Math.round(performance.now() - t0)}ms`;
  const c = createGoogleModelClient({ model: "gemini-3.8-flash", maxRetries: 0, timeoutMs: PER_CASE_TIMEOUT_MS });
  const seen: string[] = [];
  let textLen = 0;
  for await (const ev of c.stream({ system: "You are brief.", messages: [{ role: "user", content: PROMPT }], maxTokens: 512 })) {
    if (ev.type === "text") {
      if (textLen === 0) seen.push(`first text ${ms()}`);
      textLen += ev.delta.length;
    } else if (ev.type === "done") seen.push(`done ${ev.stopReason} ${ms()}`);
    else if (ev.type === "error") seen.push(`error ${ev.kind}: ${ev.detail} ${ms()}`);
  }
  return `${seen.join(", ")}, text ${textLen} chars`;
}

const key = resolveSecret("GOOGLE_API_KEY");
if (!key.ok) {
  console.error(`[gemini-latency-probe] ${key.fixHint}`);
  process.exit(1);
}
for (const c of CASES) {
  let line: string;
  try {
    line = await runRaw(c, key.key);
  } catch (err: unknown) {
    line = `FAILED: ${err instanceof Error ? err.name : "error"}`;
  }
  console.log(`[gemini-latency-probe] ${c.label}: ${line}`);
}
try {
  console.log(`[gemini-latency-probe] our adapter (AI SDK), 3.8-flash: ${await runAdapter()}`);
} catch (err: unknown) {
  console.log(`[gemini-latency-probe] our adapter: FAILED ${err instanceof Error ? err.name : "error"}`);
}
