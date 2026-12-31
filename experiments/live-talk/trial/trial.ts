import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYCHAIN_SERVICE, keychainGetMacOS } from "../../../apps/daemon/domains/secrets/index.js";
import { FakeVendor } from "../fake/server.js";
import type { LiveCall } from "../live.js";
import { LiveTalk, type TalkEvent } from "../talk.js";
import { checkOpenRouterKey } from "./openrouter-key.js";
import { wav } from "./wav.js";
import { LINES, type TrialLine } from "./lines.js";
import { READ, TALK } from "./script.js";

const CAP_USD = 1;
const RUN_CAP_USD = 0.3;
const KEEP_BACK_USD = 0.04;
const PROBE_MS = 5_000;
const NO_FINAL_MS = 2_500;
const LATE_FINAL_MS = 1_500;
const BREATH_MS = 1_200;
const CUT_BY_SOUND_MS = 700;
const THINK_MS = 1_400;
const QUIET_MS = 45_000;
const OPEN_MS = 20_000;

const faking = process.argv.includes("--fake");
const out = join(import.meta.dir, faking ? "results-fake" : "results");
mkdirSync(out, { recursive: true });
const spentFile = join(out, "spent.json");
const spentSoFar = (): number => (existsSync(spentFile) ? Number(JSON.parse(readFileSync(spentFile, "utf8"))) : 0);
const print = (line: string): void => void process.stdout.write(`${line}\n`);
type ToPage = (data: string | Uint8Array<ArrayBuffer>) => void;

interface Frame {
  type?: string;
  delta?: string;
  transcript?: string;
  response_id?: string;
  item_id?: string;
  response?: { id?: string; status?: string; usage?: unknown };
  item?: { id?: string };
  error?: unknown;
}

interface Clip {
  n: number;
  text: string;
  pcm: Int16Array[];
}
interface Run {
  mic(pcm: Int16Array): void;
  stop(note: string, quiet?: boolean): void;
  rate(given: unknown): void;
  clip(n: number): Int16Array[] | undefined;
  readonly over: boolean;
}

function startRun(line: TrialLine, key: string, toPage: ToPage | undefined): Run {
  const spentBefore = spentSoFar();
  const fake = faking ? new FakeVendor(line.fake) : undefined;
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${line.id}`;
  const frames: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const began = Date.now();
  const ms = (): number => Date.now() - began;
  const event = (what: string, more: Record<string, unknown> = {}): void => void events.push({ ms: ms(), what, ...more });
  let opened = false;
  let lastError = "";

  const raw: Int16Array[] = [];

  function logFrame(data: unknown): void {
    if (typeof data !== "string") return void frames.push({ ms: ms(), type: "binary" });
    const f = JSON.parse(data) as Frame;
    const type = String(f.type);
    if (type === "error") lastError = JSON.stringify(f.error).slice(0, 200);
    const last = frames.at(-1);
    const sound = type.endsWith("audio.delta") ? Math.round((String(f.delta).length * 0.75) / 48) : undefined;
    if (f.delta !== undefined && sound !== undefined) {
      const bytes = Buffer.from(f.delta, "base64");
      const pcm = new Int16Array(bytes.length >> 1);
      new Uint8Array(pcm.buffer).set(bytes.subarray(0, pcm.length * 2));
      raw.push(pcm);
    }
    if (sound !== undefined && last?.["type"] === type && last["ref"] === f.response_id) {
      last["soundMs"] = Number(last["soundMs"]) + sound;
      last["until"] = ms();
      return;
    }
    frames.push({
      ms: ms(), type, ref: f.response_id ?? f.response?.id ?? f.item_id ?? f.item?.id,
      ...(sound === undefined ? {} : { soundMs: sound }),
      ...(type.includes("transcript") ? { text: f.transcript ?? f.delta } : {}),
      ...(type === "response.done" ? { status: f.response?.status, usage: f.response?.usage } : {}),
      ...(type === "error" || type.startsWith("openrouter.") ? { frame: f } : {}),
    });
  }

  const call: LiveCall = fake
    ? fake.call()
    : { key, connect: (url, headers) => new WebSocket(line.url ?? url, { headers } as unknown as string[]) };
  const connect = call.connect;
  call.connect = (url, headers) => {
    const socket = connect(url, headers);
    socketNow = socket;
    socket.addEventListener("message", (ev: MessageEvent) => logFrame(ev.data));
    socket.addEventListener("close", (ev: CloseEvent) => event("socket closed", { code: ev.code, reason: ev.reason.slice(0, 200) }));
    socket.addEventListener("error", (ev) => event("socket error", { message: String((ev as ErrorEvent).message ?? "").slice(0, 200) }));
    return socket;
  };

  const clips: Clip[] = [];
  const says: Record<string, unknown>[] = [];
  let ratings: unknown;
  const save = (): void => writeFileSync(join(out, `${runId}.json`), JSON.stringify({ line: line.id, model: line.adapter.model, fake: faking, spentBefore, usd: talk?.usd ?? 0, script: { READ, TALK }, says, events, frames, ratings }, null, 1));

  let talk: LiveTalk | undefined;
  let socketNow: WebSocket | undefined;
  let now = "";
  let before = "";
  let speaking = false;
  let phrase: string | undefined;
  let donePhrase: string | undefined;
  let saying = false;
  let wasCut = false;
  let turn = 0;
  let cutting: ReturnType<typeof setTimeout> | undefined;
  let thinking: ReturnType<typeof setTimeout> | undefined;
  let noFinal: ReturnType<typeof setTimeout> | undefined;
  const tell = (m: Record<string, unknown>): void => toPage?.(JSON.stringify(m));
  const sleep = (t: number): Promise<void> => new Promise((resolve) => void setTimeout(resolve, t));
  let micOn = false;
  let playEndsAt = 0;
  let step = -1;
  let endedAt = 0;
  let userAt = 0;
  let quietSince = 0;
  let finished = false;

  async function say(text: string, part: "read" | "talk", onFirst?: () => void): Promise<void> {
    const clip: Clip = { n: clips.length, text, pcm: [] };
    clips.push(clip);
    const askedAt = ms();
    raw.length = 0;
    let first: number | undefined;
    const how = await talk!.say({ text, lang: "mul" }, "plain", (pcm) => {
      if (first === undefined) onFirst?.();
      first ??= ms();
      clip.pcm.push(pcm);
      playEndsAt = Math.max(Date.now(), playEndsAt) + pcm.length / 24;
      toPage?.(new Uint8Array(pcm.slice().buffer));
    });
    const soundMs = Math.round(clip.pcm.reduce((n, p) => n + p.length / 24, 0));
    if (first === undefined && part === "read" && raw.length > 0) {
      event("the gate refused a read sentence, played for the ear only", { n: clip.n });
      clip.pcm.push(...raw);
      for (const pcm of raw) toPage?.(new Uint8Array(pcm.slice().buffer));
      playEndsAt = Date.now() + raw.reduce((n, p) => n + p.length / 24, 0);
    }
    says.push({ part, n: clip.n, text, how, askedAt, waitMs: first === undefined ? null : first - askedAt, soundMs, ...(part === "talk" && first !== undefined ? { sinceSpeechEndMs: first - endedAt } : {}) });
    if (clip.pcm.length > 0) writeFileSync(join(out, `${runId}-${clip.n}.wav`), wav(clip.pcm));
    save();
  }
  const heardOut = async (): Promise<void> => sleep(Math.max(0, playEndsAt - Date.now()) + 300);

  function finish(note: string): void {
    if (finished) return;
    finished = true;
    const usd = talk?.usd ?? 0;
    talk?.close();
    if (fake) void fake.stop();
    clearTimeout(noFinal);
    clearTimeout(thinking);
    if (watch) clearInterval(watch);
    writeFileSync(spentFile, JSON.stringify(spentBefore + usd));
    event("finished", { note, usd });
    save();
    tell({ type: "end", note: `${note} Витрачено приблизно $${usd.toFixed(2)}. Лінію закрито, далі безкоштовно.${lastError && !opened ? ` Відповідь сервісу: ${lastError}` : ""}`, clips: clips.filter((c) => c.pcm.length > 0).map(({ n, text }) => ({ n, text })) });
    print(`${note} Приблизно $${usd.toFixed(3)}. Результат: ${join(out, `${runId}.json`)}`);
  }

  async function lastTry(): Promise<void> {
    micOn = false;
    if (!line.probe || !socketNow) return;
    event("probe: exact words by force_message");
    tell({ type: "show", note: "Остання перевірка, кілька секунд. Можна мовчати.", say: "" });
    socketNow.send(JSON.stringify({ type: "conversation.item.create", item: { type: "force_message", role: "assistant", interruptible: true, content: [{ type: "output_text", text: "Перевірка точного читання, сорок два." }] } }));
    await sleep(PROBE_MS);
  }

  const next = (): void => {
    const at = TALK[++step];
    quietSince = Date.now();
    if (!at) return void lastTry().then(() => finish("Пробу завершено. Постав оцінки нижче."));
    const after = TALK[step - 1]?.interrupt;
    tell({ type: "show", note: `Розмова, ${step + 1} з ${TALK.length}. ${after ? "Перебий відповідь, скажи зараз:" : "Прочитай уголос:"}`, say: at.ask, state: after ? "" : "Слухаю" });
    if (fake) void speakFake(fake, at.ask, [0, 900, 2_600][step] ?? 0);
  };

  async function speakFake(to: FakeVendor, text: string, pauseMs: number): Promise<void> {
    await sleep(500);
    const words = text.split(" ");
    const parts = pauseMs > 0 ? [words.slice(0, 6), words.slice(6)] : [words];
    for (const part of parts) {
      const item = to.userStart();
      for (let i = 1; i <= part.length; i++) {
        await sleep(300);
        to.userWords(item, part.slice(0, i).join(" "), ` ${part[i - 1]}`);
      }
      await sleep(700);
      to.userEnd(item, part.join(" "));
      if (line.adapter.guarantees.unasked !== "never" && line.adapter.guarantees.words !== "retold") to.own("I think that is a great question.", 900);
      await sleep(pauseMs);
    }
  }

  function turnOver(by: string): void {
    clearTimeout(noFinal);
    donePhrase = phrase;
    before = `${before} ${now}`.trim();
    now = "";
    if (before === "" && (by !== "asked" || saying || thinking !== undefined)) return;
    if (line.adapter.guarantees.turnEnd === "words") endedAt = ms();
    event("turn over", { by, step });
    tell({ type: "state", text: "Думаю" });
    clearTimeout(thinking);
    thinking = setTimeout(() => void answer(), THINK_MS);
  }

  async function answer(): Promise<void> {
    thinking = undefined;
    const at = TALK[step];
    if (!at || finished) return;
    event("heard", { step, asked: at.ask, heard: before });
    before = "";
    const mine = ++turn;
    wasCut = false;
    saying = true;
    await say(at.answer, "talk", () => {
      tell({ type: "state", text: `Відповідає: ${at.answer}` });
      if (at.interrupt) next();
    });
    if (!at.interrupt) await heardOut();
    if (mine !== turn) return;
    saying = false;
    if (at.interrupt || wasCut) return;
    await sleep(BREATH_MS);
    while (speaking && now === "" && !finished) await sleep(100);
    if (mine === turn && !finished && now === "" && before === "") next();
  }

  function cut(by: string): void {
    if (Date.now() >= playEndsAt) return;
    event("cut", { step, afterUserStartMs: userAt === 0 ? null : Date.now() - userAt, leftMs: playEndsAt - Date.now(), by });
    playEndsAt = 0;
    wasCut = true;
    talk!.userSpoke();
    tell({ type: "cut" });
  }

  function onTalk(ev: TalkEvent): void {
    if (ev.kind !== "meter") quietSince = Date.now();
    switch (ev.kind) {
      case "user-start":
        userAt = Date.now();
        speaking = true;
        clearTimeout(thinking);
        clearTimeout(noFinal);
        thinking = undefined;
        tell({ type: "state", text: "Слухаю" });
        clearTimeout(cutting);
        if (!line.adapter.guarantees.wordsDuringSpeech) cutting = setTimeout(() => cut("by sound"), CUT_BY_SOUND_MS);
        return event("user-start");
      case "user-end":
        endedAt = ms();
        speaking = false;
        clearTimeout(cutting);
        clearTimeout(noFinal);
        noFinal = setTimeout(() => turnOver("no final words"), LATE_FINAL_MS);
        return event("user-end");
      case "user-words":
        if (ev.text.trim() === "" || (ev.phrase !== undefined && ev.phrase === donePhrase)) return;
        phrase = ev.phrase;
        now = ev.how === "more" ? now + ev.text : ev.text;
        tell({ type: "heard", text: `${before} ${now}`.trim() });
        cut(ev.text);
        if (ev.final && !speaking) return turnOver("final");
        if (line.adapter.guarantees.turnEnd === "words" && !speaking) {
          clearTimeout(noFinal);
          noFinal = setTimeout(() => turnOver("quiet"), NO_FINAL_MS);
        }
        return;
      case "wants-answer":
        event("asked for an answer");
        return turnOver("asked");
      case "dropped":
        return event("dropped", { why: ev.why, soundMs: ev.ms, ref: ev.ref });
      case "meter":
        writeFileSync(spentFile, JSON.stringify(spentBefore + (ev.usd ?? 0)));
        return tell({ type: "cost", usd: spentBefore + (ev.usd ?? 0), cap: CAP_USD });
      case "ended":
        event("ended", { why: ev.why });
        return finish(whyEnded(ev.why));
      default:
        return event(ev.kind);
    }
  }
  function whyEnded(why: string): string {
    if (why === "limit") return opened ? "Досягнуто ліміту цієї проби." : `${line.who}: на балансі замало грошей. OpenRouter просить близько $1 на рахунку.`;
    if (why === "refused") return `${line.who}: ${line.secret.startsWith("COMPAT") ? "сервіс відмовив у цій живій моделі" : "ключ або доступ до цієї моделі відхилено"}.`;
    return `${line.who}: розмову закрито (${why}).`;
  }

  let watch: ReturnType<typeof setInterval> | undefined;

  async function run(): Promise<void> {
    const opening = Date.now();
    talk = new LiveTalk({ adapter: line.adapter, call, label: line.title, voice: line.voice, left: () => Math.min(RUN_CAP_USD, CAP_USD - KEEP_BACK_USD - spentBefore) });
    const late = setTimeout(() => finish(`${line.who}: немає відповіді за 20 секунд.`), OPEN_MS);
    await talk.open(onTalk, line.langs);
    clearTimeout(late);
    if (finished) return;
    opened = true;
    event("open", { handshakeMs: Date.now() - opening });
    quietSince = Date.now();
    watch = setInterval(() => {
      if (micOn && Date.now() > playEndsAt && Date.now() - quietSince > QUIET_MS) finish("45 секунд тиші, тож розмову закрито.");
    }, 250);
    for (const [i, text] of READ.entries()) {
      if (finished) return;
      tell({ type: "show", note: `Читання, ${i + 1} з ${READ.length}. Просто слухай.`, say: text });
      await say(text, "read");
      await heardOut();
    }
    if (finished) return;
    micOn = true;
    next();
  }


  run().catch((err: unknown) => finish(`Помилка програми: ${err instanceof Error ? err.message : "невідома"}.`));
  return {
    mic: (pcm) => {
      if (micOn && !finished) talk?.mic(pcm);
    },
    stop: (note, quiet = false) => {
      if (quiet) toPage = undefined;
      finish(note);
    },
    rate: (given) => {
      ratings = given;
      save();
    },
    clip: (n) => clips[n]?.pcm,
    get over() {
      return finished;
    },
  };
}

const token = crypto.randomUUID();
const nonce = crypto.randomUUID();
const page = readFileSync(join(import.meta.dir, "page.html"), "utf8").replaceAll("NONCE", nonce);
let current: Run | undefined;
let toPage: ToPage | undefined;
const done = new Set<string>();
const list = (): void => toPage?.(JSON.stringify({ type: "lines", spent: spentSoFar(), cap: CAP_USD, lines: LINES.map(({ id, title, who, about }) => ({ id, title, who, about, done: done.has(id) })) }));

let checking = false;
async function choose(id: string): Promise<void> {
  const line = LINES.find((l) => l.id === id);
  if (!line || checking || (current && !current.over)) return;
  const refuse = (note: string): void => void toPage?.(JSON.stringify({ type: "end", note, clips: [] }));
  if (spentSoFar() >= CAP_USD - KEEP_BACK_USD) return refuse(`Спільний ліміт $${CAP_USD} вже використано. Нічого не запускаю.`);
  const found = faking ? { ok: true as const, value: "" } : keychainGetMacOS(KEYCHAIN_SERVICE, line.secret);
  if (!found.ok) return refuse(`${line.secret.startsWith("COMPAT") ? "Ключа OpenRouter" : "Ключа Grok"} немає в Engine або Mac не дав його прочитати. Гроші не витрачено.`);
  if (!faking && line.secret === "COMPAT_OPENROUTER_API_KEY") {
    checking = true;
    const key = await checkOpenRouterKey(found.value);
    checking = false;
    print(`Ключ OpenRouter: ${key === "works" ? "дійсний" : key === "refused" ? "не прийнято" : "не вдалося перевірити"}.`);
    if (key === "refused") return refuse("OpenRouter не приймає сам ключ: він неправильний, вимкнений або прострочений. Гроші не витрачено.");
  }
  done.add(id);
  current = startRun(line, found.value, toPage);
}
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, srv) {
    const url = new URL(req.url);
    if (req.headers.get("host") !== `127.0.0.1:${srv.port}`) return new Response("no", { status: 403 });
    if (url.pathname === "/") {
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}' blob:; worker-src blob:; style-src 'nonce-${nonce}'; connect-src 'self' ws://127.0.0.1:${srv.port}; media-src 'self'` } });
    }
    if (url.searchParams.get("t") !== token) return new Response("no", { status: 403 });
    if (url.pathname === "/ws" && req.headers.get("origin") === `http://127.0.0.1:${srv.port}` && !toPage) return srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 });
    if (url.pathname === "/rate" && req.method === "POST") {
      current?.rate(JSON.parse((await req.text()).slice(0, 10_000)));
      print("Оцінки збережено.");
      list();
      return new Response("ok");
    }
    const clip = current?.clip(Number(/^\/clip\/(\d+)$/.exec(url.pathname)?.[1] ?? -1));
    return clip ? new Response(wav(clip), { headers: { "content-type": "audio/wav" } }) : new Response("no", { status: 404 });
  },
  websocket: {
    open(ws) {
      toPage = (data) => void ws.send(data);
      list();
    },
    message(_ws, data) {
      if (data === "stop") return current?.stop("Зупинено.");
      if (data === "list") return list();
      if (typeof data === "string") return choose(data);
      current?.mic(new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
    },
    close() {
      toPage = undefined;
      current?.stop("Вкладку закрито.", true);
      print("Вкладку закрито. Проби завершено, це вікно можна закрити.");
      setTimeout(() => process.exit(0), 500);
    },
  },
});
process.on("SIGINT", () => {
  current?.stop("Зупинено.");
  process.exit(0);
});
const address = `http://127.0.0.1:${server.port}/#${token}`;
if (process.argv.includes("--no-open")) print(address);
else {
  Bun.spawn(["/usr/bin/open", address]);
  print("Відкрив сторінку проби в браузері. Не закривай це вікно, поки не збережеш оцінки.");
}
