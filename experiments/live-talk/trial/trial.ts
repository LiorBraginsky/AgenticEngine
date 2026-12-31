import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEYCHAIN_SERVICE, keychainGetMacOS } from "../../../apps/daemon/domains/secrets/index.js";
import { FakeVendor } from "../fake/server.js";
import type { LiveCall } from "../live.js";
import { LiveTalk, type TalkEvent } from "../talk.js";
import { LINES, type TrialLine } from "./lines.js";
import { READ, TALK } from "./script.js";

const CAP_USD = 1;
const RUN_CAP_USD = 0.3;
const KEEP_BACK_USD = 0.04;
const PROBE_MS = 5_000;
const NO_FINAL_MS = 2_500;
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
function wav(pcm: readonly Int16Array[]): Uint8Array<ArrayBuffer> {
  const body = Buffer.concat(pcm.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + body.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24_000, 24);
  head.writeUInt32LE(48_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(body.length, 40);
  return new Uint8Array(Buffer.concat([head, body]));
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
  let heardSoFar = "";
  let noFinal: ReturnType<typeof setTimeout> | undefined;
  const tell = (m: Record<string, unknown>): void => toPage?.(JSON.stringify(m));
  const sleep = (t: number): Promise<void> => new Promise((resolve) => void setTimeout(resolve, t));
  let micOn = false;
  let playEndsAt = 0;
  let step = -1;
  let answered = -1;
  let endedAt = 0;
  let userAt = 0;
  let quietSince = 0;
  let finished = false;

  async function say(text: string, part: "read" | "talk"): Promise<void> {
    const clip: Clip = { n: clips.length, text, pcm: [] };
    clips.push(clip);
    const askedAt = ms();
    raw.length = 0;
    let first: number | undefined;
    const how = await talk!.say({ text, lang: "uk" }, "plain", (pcm) => {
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
    if (noFinal) clearTimeout(noFinal);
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
    const now = TALK[++step];
    quietSince = Date.now();
    if (!now) return void lastTry().then(() => finish("Пробу завершено. Постав оцінки нижче."));
    tell({ type: "show", note: `Розмова, ${step + 1} з ${TALK.length}. Прочитай уголос:${now.interrupt ? " (а посеред відповіді перебий: «Стоп, досить, я зрозумів»)" : ""}`, say: now.ask });
    if (fake) setTimeout(() => {
      fake.userSays(now.ask);
      if (line.adapter.guarantees.unasked !== "never" && line.adapter.guarantees.words !== "retold") fake.own("I think that is a great question.", 900);
    }, 400);
  };

  async function answer(heard: string): Promise<void> {
    const at = TALK[step];
    if (!at) return;
    if (answered === step) return event("extra phrase", { step, heard });
    answered = step;
    const mine = step;
    event("heard", { step: mine, asked: at.ask, heard });
    await sleep(THINK_MS);
    if (at.interrupt) next();
    await say(at.answer, "talk");
    if (at.interrupt) return;
    await heardOut();
    if (step === mine && !finished) next();
  }

  function turnOver(by: string): void {
    if (line.adapter.guarantees.turnEnd === "words") endedAt = ms();
    const heard = heardSoFar;
    heardSoFar = "";
    if (noFinal) clearTimeout(noFinal);
    event("turn over", { by });
    void answer(heard);
  }

  function onTalk(ev: TalkEvent): void {
    if (ev.kind !== "meter") quietSince = Date.now();
    switch (ev.kind) {
      case "user-start":
        userAt = Date.now();
        return event("user-start");
      case "user-end":
        endedAt = ms();
        return event("user-end");
      case "user-words":
        if (ev.text.trim() === "") return;
        heardSoFar = ev.how === "more" ? heardSoFar + ev.text : ev.text;
        tell({ type: "heard", text: heardSoFar });
        if (noFinal) clearTimeout(noFinal);
        if (!ev.final && line.adapter.guarantees.turnEnd === "words") noFinal = setTimeout(() => turnOver("quiet"), NO_FINAL_MS);
        if (Date.now() < playEndsAt) {
          event("cut", { afterUserStartMs: Date.now() - userAt, leftMs: playEndsAt - Date.now(), words: ev.text });
          playEndsAt = 0;
          talk!.userSpoke();
          tell({ type: "cut" });
        }
        if (ev.final) turnOver("final");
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
    if (why === "refused") return `${line.who}: ключ або доступ до цієї моделі відхилено.`;
    return `${line.who}: розмову закрито (${why}).`;
  }

  let watch: ReturnType<typeof setInterval> | undefined;

  async function run(): Promise<void> {
    const opening = Date.now();
    talk = new LiveTalk({ adapter: line.adapter, call, label: line.title, voice: line.voice, left: () => Math.min(RUN_CAP_USD, CAP_USD - KEEP_BACK_USD - spentBefore) });
    const late = setTimeout(() => finish(`${line.who}: немає відповіді за 20 секунд.`), OPEN_MS);
    await talk.open(onTalk, ["uk"]);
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

function choose(id: string): void {
  const line = LINES.find((l) => l.id === id);
  if (!line || (current && !current.over)) return;
  const refuse = (note: string): void => void toPage?.(JSON.stringify({ type: "end", note, clips: [] }));
  if (spentSoFar() >= CAP_USD - KEEP_BACK_USD) return refuse(`Спільний ліміт $${CAP_USD} вже використано. Нічого не запускаю.`);
  const found = faking ? { ok: true as const, value: "" } : keychainGetMacOS(KEYCHAIN_SERVICE, line.secret);
  if (!found.ok) return refuse(`${line.secret.startsWith("COMPAT") ? "Ключа OpenRouter" : "Ключа Grok"} немає в Engine або Mac не дав його прочитати. Гроші не витрачено.`);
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
