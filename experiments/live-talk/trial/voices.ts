import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYCHAIN_SERVICE, keychainGetMacOS } from "../../../apps/daemon/domains/secrets/index.js";
import { DEFAULT_WORKER_SCRIPT, ProcessVoiceWorker } from "../../../apps/daemon/domains/voice/worker-host.js";
import { pcmOf, z } from "../vendors/wire.js";
import { wav } from "./wav.js";

type Lang = "en" | "uk";
const TEXTS: Record<Lang, readonly string[]> = {
  en: [
    "Hi! I'm Engine. I found your notes from Monday, and there is one thing we should talk about.",
    "Your meeting with Anna Shevchuk moved to Thursday, January 14, at 3:30 in the afternoon.",
    "You spent $47.20 on coffee this month. That's twelve percent more than in November.",
  ],
  uk: [
    "Привіт! Я Engine. Знайшов твої нотатки з понеділка, і там є одна річ, про яку варто поговорити.",
    "На рахунку залишилось 2 480 гривень, а зустріч з Анною Шевчук перенесли на четвер, на 15:30.",
    "Ладно, щас гляну. Я закрив pull request 642, всі tests зелені, але дощ і ґанок лишились.",
  ],
};
const LANGS = Object.keys(TEXTS) as Lang[];
const CAP_USD = 1;
const AWAY_MS = 5 * 60_000;
const CALL_MS = 60_000;
const POKKA_MS = 5 * 60_000;

interface Made {
  pcm: Int16Array;
  firstMs: number;
  allMs: number;
}
interface Voice {
  id: string;
  service: string;
  model: string;
  voice: string;
  language: string;
  langs: readonly Lang[];
  usd(text: string, pcm: Int16Array | undefined): number;
  speak(text: string, lang: Lang): Promise<Made>;
}

class Refused extends Error {}

const fake = process.argv.includes("--fake");
const out = join(import.meta.dir, fake ? "results-fake" : "results", "voices");
mkdirSync(out, { recursive: true });
const print = (line: string): void => void process.stdout.write(`${line}\n`);

function keyOf(name: "MODEL_XAI_API_KEY" | "GOOGLE_API_KEY"): string {
  if (fake) return "";
  const found = keychainGetMacOS(KEYCHAIN_SERVICE, name);
  if (!found.ok) throw new Refused("ключа немає в Engine або Mac не дав його прочитати");
  return found.value;
}

const Refusal = z.object({ error: z.union([z.string(), z.object({ message: z.string().optional() })]).optional(), code: z.unknown() });

async function* bodyOf(url: string, headers: Record<string, string>, body: unknown): AsyncGenerator<Uint8Array> {
  if (fake) {
    await Bun.sleep(200);
    if (JSON.stringify(body).includes('"uk"')) throw new Refused("400 language is not supported");
    const pcm = Int16Array.from({ length: 24_000 }, (_, i) => Math.sin(i / 20) * 6_000);
    const bytes = new Uint8Array(pcm.buffer);
    yield url.includes("google") ? new TextEncoder().encode(`data: ${JSON.stringify({ event_type: "step.delta", delta: { type: "audio", data: Buffer.from(bytes).toString("base64") } })}\n\ndata: {"event_type":"interaction.completed","interaction":{"status":"completed"}}\n\n`) : bytes;
    return;
  }
  const res = await fetch(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(CALL_MS), redirect: "error" });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 10_000);
    let why = "";
    try {
      const { error } = Refusal.parse(JSON.parse(text));
      why = (typeof error === "string" ? error : error?.message) ?? "";
    } catch {
      why = "";
    }
    for (const secret of Object.values(headers)) why = why.replaceAll(secret.replace("Bearer ", ""), "…");
    throw new Refused(`${res.status} ${why.replace(/\S*\*{3,}\S*|\b(xai-|AIza)\S+/g, "…").slice(0, 200)}`);
  }
  if (res.body) yield* res.body as unknown as AsyncIterable<Uint8Array>;
}

const join16 = (parts: readonly Uint8Array[]): Int16Array => pcmOf(Buffer.concat(parts).toString("base64"));

async function grokSpeaks(text: string, language: string): Promise<Made> {
  const headers = { authorization: `Bearer ${keyOf("MODEL_XAI_API_KEY")}` };
  const asked = Date.now();
  let first = 0;
  const parts: Uint8Array[] = [];
  for await (const part of bodyOf("https://api.grok.com/v1/tts", headers, { text, voice_id: "eve", language, output_format: { codec: "pcm", sample_rate: 24_000 } })) {
    first ||= Date.now();
    parts.push(part);
  }
  return { pcm: join16(parts), firstMs: first - asked, allMs: Date.now() - asked };
}

const GoogleEvent = z.object({
  event_type: z.string(),
  delta: z.object({ type: z.string(), data: z.string().nullish(), mime_type: z.string().nullish(), sample_rate: z.number().nullish() }).nullish(),
  error: z.object({ message: z.string().nullish() }).nullish(),
  interaction: z.object({ status: z.string().nullish() }).nullish(),
});

async function googleSpeaks(text: string, model: string): Promise<Made> {
  const headers = { "x-goog-api-key": keyOf("GOOGLE_API_KEY") };
  const asked = Date.now();
  let first = 0;
  let rest = "";
  let whole = false;
  const parts: Uint8Array[] = [];
  const decoder = new TextDecoder();
  const body = { store: false, model, stream: true, input: [{ type: "user_input", content: [{ type: "text", text }] }], response_format: { type: "audio" }, generation_config: { speech_config: [{ voice: "Kore" }] } };
  for await (const part of bodyOf("https://generativelanguage.googleapis.com/v1beta/interactions", headers, body)) {
    const lines = (rest + decoder.decode(part, { stream: true })).split(/\r?\n/);
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:") || !line.includes("{")) continue;
      const ev = GoogleEvent.parse(JSON.parse(line.slice(5)));
      if (ev.event_type === "error") throw new Refused(ev.error?.message?.slice(0, 200) ?? "помилка сервісу");
      if (ev.event_type === "step.delta" && ev.delta?.type === "audio") {
        if ((ev.delta.sample_rate ?? 24_000) !== 24_000) throw new Refused(`несподівана частота ${ev.delta.sample_rate}`);
        first ||= Date.now();
        parts.push(Buffer.from(ev.delta.data ?? "", "base64"));
      }
      if (ev.event_type === "interaction.completed") whole = ev.interaction?.status === "completed";
    }
  }
  if (!whole) throw new Refused("звук обірвався");
  return { pcm: join16(parts), firstMs: first - asked, allMs: Date.now() - asked };
}

let worker: ProcessVoiceWorker | undefined;
const late = (ms: number): Promise<never> => new Promise((_, reject) => void setTimeout(() => reject(new Refused("Pokka не завантажилась вчасно")), ms).unref());

async function pokkaSpeaks(text: string, lang: Lang): Promise<Made> {
  worker ??= new ProcessVoiceWorker(fake ? ["python3", DEFAULT_WORKER_SCRIPT, "--fake"] : undefined);
  await Promise.race([worker.ensureLoaded({ stt: "whisper-large-v3-turbo", cloudHears: true, tts: { en: "pokka", uk: "pokka" }, added: ["uk"] }), late(POKKA_MS)]);
  const asked = Date.now();
  let first = 0;
  const parts: Uint8Array[] = [];
  await worker.tts(text, lang, (pcm) => {
    first ||= Date.now();
    parts.push(new Uint8Array(pcm.slice().buffer));
  }).done;
  return { pcm: join16(parts), firstMs: first - asked, allMs: Date.now() - asked };
}

const grokUsd = (text: string): number => (text.length * 15) / 1_000_000;
const googleUsd = (perMillion: number) => (_text: string, pcm: Int16Array | undefined): number => ((pcm ? pcm.length / 24_000 : 12) * 25 * perMillion) / 1_000_000;
const VOICES: readonly Voice[] = [
  { id: "grok-auto", service: "Grok", model: "tts", voice: "Eve", language: "auto", langs: ["en", "uk"], usd: grokUsd, speak: (text) => grokSpeaks(text, "auto") },
  { id: "grok-uk", service: "Grok", model: "tts", voice: "Eve", language: "uk", langs: ["uk"], usd: grokUsd, speak: (text) => grokSpeaks(text, "uk") },
  { id: "google-flash-lite", service: "Google", model: "gemini-3.8-flash-lite-tts", voice: "Kore", language: "сама визначає", langs: ["en", "uk"], usd: googleUsd(12), speak: (text) => googleSpeaks(text, "gemini-3.8-flash-lite-tts") },
  { id: "google-flash", service: "Google", model: "gemini-3.8-flash-tts", voice: "Kore", language: "сама визначає", langs: ["en", "uk"], usd: googleUsd(18), speak: (text) => googleSpeaks(text, "gemini-3.8-flash-tts") },
  { id: "pokka", service: "Pokka на цьому Mac", model: "pokka", voice: "uk", language: "за мовою речення", langs: ["en", "uk"], usd: () => 0, speak: pokkaSpeaks },
];

const Clip = z.object({ firstMs: z.number(), allMs: z.number(), soundMs: z.number() });
const Row = z.object({ id: z.string(), lang: z.enum(["en", "uk"]), service: z.string(), model: z.string(), voice: z.string(), language: z.string(), clips: z.array(Clip), refused: z.string().optional(), rating: z.union([z.number().min(1).max(10), z.literal("не говорить")]).optional() });
type Row = z.infer<typeof Row>;
const Saved = z.object({ usd: z.number(), order: z.array(z.string()), rows: z.array(Row) });

const file = join(out, "voices.json");
const rowsNow = (): Row[] => LANGS.flatMap((lang) => VOICES.filter((v) => v.langs.includes(lang)).map(({ id, service, model, voice, language }) => ({ id, lang, service, model, voice, language, clips: [] })));
const state = existsSync(file) ? Saved.parse(JSON.parse(readFileSync(file, "utf8"))) : { usd: 0, order: VOICES.map((v) => v.id).sort(() => Math.random() - 0.5), rows: rowsNow() };
const save = (): void => writeFileSync(file, JSON.stringify(state, null, 1));
const wavFile = (row: Row, n: number): string => join(out, `${row.id}-${row.lang}-${n}.wav`);
let ready = false;

async function patient(speak: () => Promise<Made>): Promise<Made> {
  for (let left = 3; ; left--) {
    try {
      return await speak();
    } catch (err) {
      if (left === 0 || !(err instanceof Refused) || !err.message.startsWith("429")) throw err;
      await Bun.sleep(30_000);
    }
  }
}

async function make(voice: Voice): Promise<void> {
  for (const row of state.rows.filter((r) => r.id === voice.id)) {
    const texts = TEXTS[row.lang];
    delete row.refused;
    while (row.clips.length < texts.length && row.refused === undefined) {
      const text = texts[row.clips.length] ?? "";
      const most = voice.usd(text, undefined);
      if (state.usd + most > CAP_USD) row.refused = "спільний ліміт $1 вичерпано";
      else {
        state.usd += most;
        save();
        try {
          const made = await patient(() => voice.speak(text, row.lang));
          state.usd += voice.usd(text, made.pcm) - most;
          if (made.pcm.length === 0) throw new Refused("сервіс не дав звуку");
          writeFileSync(wavFile(row, row.clips.length), wav([made.pcm]));
          row.clips.push({ firstMs: made.firstMs, allMs: made.allMs, soundMs: Math.round(made.pcm.length / 24) });
        } catch (err) {
          row.refused = err instanceof Refused ? err.message : err instanceof Error ? `${err.name}: ${err.message.slice(0, 120)}` : "невідома помилка";
        }
      }
      save();
    }
  }
}

const letter = (row: Row): string => String.fromCharCode(65 + state.order.indexOf(row.id));
const byLetter = (a: Row, b: Row): number => letter(a).localeCompare(letter(b));
const nameOf = (r: Row): string => `${r.service}, ${r.model}, голос ${r.voice}, мова: ${r.language}${r.clips[0] ? `, перший звук за ${(r.clips[0].firstMs / 1000).toFixed(1)} с` : ""}`;
const view = (): unknown => {
  const toRate = state.rows.filter((r) => r.clips.length > 0);
  const over = ready && toRate.every((r) => r.rating !== undefined);
  return {
    ready, over, usd: state.usd, cap: CAP_USD, texts: TEXTS,
    rows: [...toRate].sort(byLetter).map((r) => ({ key: `${r.id}/${r.lang}`, lang: r.lang, letter: letter(r), clips: r.clips.length, rating: r.rating ?? null, name: over ? nameOf(r) : "" })),
    refused: over ? state.rows.filter((r) => r.refused !== undefined).map((r) => `${nameOf(r)} (${r.lang}): ${r.refused}`) : [],
  };
};

const token = crypto.randomUUID();
const nonce = crypto.randomUUID();
const page = readFileSync(join(import.meta.dir, "voices.html"), "utf8").replaceAll("NONCE", nonce);
const Rate = z.object({ key: z.string(), rating: Row.shape.rating.unwrap() });
let askedAt = Date.now();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, srv) {
    const url = new URL(req.url);
    if (req.headers.get("host") !== `127.0.0.1:${srv.port}`) return new Response("no", { status: 403 });
    if (url.pathname === "/") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; media-src 'self'` } });
    if (url.searchParams.get("t") !== token) return new Response("no", { status: 403 });
    askedAt = url.pathname === "/bye" ? Date.now() - AWAY_MS + 6_000 : Date.now();
    if (url.pathname === "/rate" && req.method === "POST") {
      const given = Rate.safeParse(await req.json());
      const row = state.rows.find((r) => `${r.id}/${r.lang}` === given.data?.key);
      if (!row || !given.data) return new Response("no", { status: 400 });
      row.rating = given.data.rating;
      save();
    }
    const clip = /^\/clip\/([\w-]+)\/(en|uk)\/([0-2])$/.exec(url.pathname);
    if (!clip) return Response.json(view());
    const row = state.rows.find((r) => r.id === clip[1] && r.lang === clip[2]);
    return row && Number(clip[3]) < row.clips.length ? new Response(new Uint8Array(readFileSync(wavFile(row, Number(clip[3])))), { headers: { "content-type": "audio/wav" } }) : new Response("no", { status: 404 });
  },
});

async function quit(note: string): Promise<void> {
  save();
  print(`${note} Витрачено приблизно $${state.usd.toFixed(3)}. Результат: ${file}`);
  await worker?.dispose();
  process.exit(0);
}
process.on("SIGINT", () => void quit("Зупинено."));
setInterval(() => {
  if (Date.now() - askedAt > AWAY_MS) void quit("Вкладку закрито.");
}, 2_000);

const address = `http://127.0.0.1:${server.port}/#${token}`;
if (process.argv.includes("--no-open")) print(address);
else {
  Bun.spawn(["/usr/bin/open", address]);
  askedAt = Date.now() + 20_000;
  print("Відкрив сторінку з голосами в браузері. Не закривай це вікно, поки не поставиш оцінки.");
}
await Promise.all([...Map.groupBy(VOICES, (v) => v.service).values()].map(async (voices) => {
  for (const v of voices) await make(v);
}));
ready = true;
await worker?.dispose();
