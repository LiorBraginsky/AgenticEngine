import type { KeyProblem } from "@agentic/contracts";
import { readCapped } from "@agentic/kernel";
import type { z } from "zod";
import { SpeechError, type OnPcm, type SpeechCall, type SpeechFault } from "../../speech.js";

export const HEAR_TIMEOUT_MS = 30_000;
export const SILENCE_TIMEOUT_MS = 10_000;
export const LIST_TIMEOUT_MS = 4_000;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_REFUSAL_BYTES = 64 * 1024;
const MAX_SAMPLE_BYTES = 4 * 1024 * 1024;
const MAX_SPEECH_BYTES = 24_000 * 2 * 300;

export type SpeechRequest = Pick<RequestInit, "method" | "headers" | "body">;

const FAULTS: Readonly<Record<number, "refused" | "limit">> = { 401: "refused", 403: "refused", 402: "limit", 429: "limit" };

export function faultOfStatus(status: number): SpeechFault {
  return FAULTS[status] ?? "failed";
}

const PROBLEMS: Readonly<Record<KeyProblem, SpeechFault>> = { key_refused: "refused", no_credit: "limit" };

async function faultOfReply({ refusal }: SpeechCall, res: Response): Promise<SpeechFault> {
  const body = refusal && (await readCapped(res, MAX_REFUSAL_BYTES).catch(() => null));
  if (!refusal) await res.body?.cancel().catch(() => undefined);
  const problem = refusal?.(res.status, body ?? "");
  return problem ? PROBLEMS[problem] : faultOfStatus(res.status);
}

async function open(call: SpeechCall, url: string, init: SpeechRequest, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await call.fetch(url, { ...init, signal, redirect: "manual" });
  } catch {
    throw new SpeechError("offline");
  }
  if (res.ok) return res;
  throw new SpeechError(await faultOfReply(call, res), res.status);
}

export function within(call: SpeechCall, ms: number): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(ms), ...(call.signal ? [call.signal] : [])]);
}

async function whileOnline<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    throw err instanceof SpeechError ? err : new SpeechError("offline");
  }
}

export async function askJson<S extends z.ZodTypeAny>(call: SpeechCall, url: string, init: SpeechRequest, schema: S, timeoutMs: number): Promise<z.output<S>> {
  const res = await open(call, url, init, within(call, timeoutMs));
  const text = await whileOnline(readCapped(res, MAX_JSON_BYTES));
  let body: unknown;
  try {
    body = JSON.parse(text ?? "");
  } catch {
    throw new SpeechError("failed");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new SpeechError("failed");
  return parsed.data as z.output<S>;
}

const SAMPLE_TYPES = { "audio/mpeg": "audio/mpeg", "audio/mp3": "audio/mpeg", "audio/wav": "audio/wav", "audio/x-wav": "audio/wav", "audio/ogg": "audio/ogg" } as const;

export async function fetchSample(call: SpeechCall, url: string, hosts: readonly string[]): Promise<{ type: "audio/mpeg" | "audio/wav" | "audio/ogg"; audio: string }> {
  const at = URL.canParse(url) ? new URL(url) : undefined;
  if (at?.protocol !== "https:" || at.port !== "" || !hosts.includes(at.hostname)) throw new SpeechError("unavailable");
  const res = await open(call, at.href, {}, within(call, LIST_TIMEOUT_MS));
  const said = contentType(res);
  const type = Object.entries(SAMPLE_TYPES).find(([name]) => name === said)?.[1];
  if (type === undefined) throw new SpeechError("failed");
  const parts: Uint8Array[] = [];
  await whileOnline(readChunks(res, MAX_SAMPLE_BYTES, (c) => parts.push(c)));
  return { type, audio: Buffer.concat(parts).toString("base64") };
}

export async function streamPcm(call: SpeechCall, url: string, init: SpeechRequest, onPcm: OnPcm): Promise<void> {
  const quiet = new AbortController();
  let timer = setTimeout(() => quiet.abort(), SILENCE_TIMEOUT_MS);
  const signal = AbortSignal.any([quiet.signal, ...(call.signal ? [call.signal] : [])]);
  try {
    const res = await open(call, url, init, signal);
    if (!isRawAudio(contentType(res))) {
      await res.body?.cancel().catch(() => undefined);
      throw new SpeechError("failed");
    }
    let odd: Uint8Array = new Uint8Array(0);
    await whileOnline(readChunks(res, MAX_SPEECH_BYTES, (chunk) => {
      clearTimeout(timer);
      timer = setTimeout(() => quiet.abort(), SILENCE_TIMEOUT_MS);
      const bytes = Buffer.concat([odd, chunk]);
      const whole = bytes.length - (bytes.length % 2);
      odd = bytes.subarray(whole);
      if (whole === 0) return;
      const pcm = new Int16Array(whole / 2);
      new Uint8Array(pcm.buffer).set(bytes.subarray(0, whole));
      onPcm(pcm);
    }));
  } finally {
    clearTimeout(timer);
  }
}

function contentType(res: Response): string {
  return (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

const RAW_AUDIO = new Set(["", "audio/pcm", "audio/l16", "audio/raw", "audio/x-raw", "application/octet-stream"]);

function isRawAudio(type: string): boolean {
  return RAW_AUDIO.has(type);
}

async function readChunks(res: Response, maxBytes: number, onChunk: (chunk: Uint8Array) => void): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SpeechError("failed");
    }
    onChunk(value);
  }
}

export function wavOf(pcm: Int16Array, rate = 16_000): Blob {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.byteLength, 40);
  return new Blob([header, bytesOf(pcm)], { type: "audio/wav" });
}

export function bytesOf(pcm: Int16Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(pcm.buffer as ArrayBuffer, pcm.byteOffset, pcm.byteLength);
}

export const withSpeed = (speed: number): { speed?: number } => (speed === 1 ? {} : { speed });

export function shortCode(tag: string | null | undefined): string {
  try {
    return new Intl.Locale(tag ?? "").language;
  } catch {
    return "";
  }
}
