import type { ServerWebSocket } from "bun";
import type { LiveCall, LiveSeed } from "../live.js";
import { SOUND_RATE } from "../live.js";
import type { Dialect, Received } from "./dialects.js";

export const FAKE_KEY = "fake".repeat(4);
export const OURS = 1_000;
export const OWN = 2_000;
const CHUNK_MS = 100;

export interface Reply {
  words: string;
  ms?: number;
  mark?: number;
  tag?: string | undefined;
  order?: "words-first" | "sound-first" | "together";
  pace?: "real" | "fast" | "burst";
  after?: number;
  ends?: boolean;
  told?: string;
  tail?: { words: string; ms: number };
}

interface Playing extends Reply {
  ref: string;
  cancelled: boolean;
}

interface Conn {
  ws: ServerWebSocket<unknown>;
  up: boolean;
  open: boolean;
  queue: Playing[];
  playing: Playing | undefined;
}

export interface Got {
  at: number;
  conn: number;
  what: Received;
}

const EVERY: Record<NonNullable<Reply["pace"]>, number> = { real: CHUNK_MS, fast: 20, burst: 0 };
export const spokenMs = (text: string): number => Math.max(300, Math.round((text.length * 60) / CHUNK_MS) * CHUNK_MS);
const soundOf = (mark: number): Int16Array => new Int16Array((SOUND_RATE * CHUNK_MS) / 1_000).fill(mark);

export class FakeVendor {
  readonly got: Got[] = [];
  readonly sent: { at: number; type: string }[] = [];
  readonly conns: Conn[] = [];
  readonly keys: string[] = [];
  mostOpen = 0;
  refuse: number | undefined;
  ignoreCancel = false;
  sayLatencyMs = 200;
  expiresInMs = 2 * 60 * 60_000;
  answer: (say: Extract<Received, { kind: "say" }>, n: number) => Reply | readonly Reply[] | undefined = (say) => ({ words: say.text });
  inFlight = { toServer: 0, toClient: 0 };
  private says = 0;
  private refs = 0;
  private items = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(readonly dialect: Dialect) {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, server) => {
        this.keys.push(req.headers.get("authorization")?.replace("Bearer ", "") ?? req.headers.get("x-goog-api-key") ?? "");
        if (this.refuse !== undefined) return new Response("no", { status: this.refuse });
        return server.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 });
      },
      websocket: {
        open: (ws) => {
          this.conns.push({ ws, up: false, open: true, queue: [], playing: undefined });
          this.mostOpen = Math.max(this.mostOpen, this.openSockets);
        },
        close: (ws) => {
          const conn = this.conns.find((c) => c.ws === ws);
          if (conn) conn.open = false;
        },
        message: (ws, data) => {
          this.inFlight.toServer--;
          this.message(this.conns.findIndex((c) => c.ws === ws), JSON.parse(String(data)) as Record<string, unknown>);
        },
      },
    });
  }

  get openSockets(): number {
    return this.conns.filter((c) => c.open).length;
  }

  readonly tried: string[] = [];

  call(opts: { withBase?: boolean } = {}): LiveCall {
    return {
      key: FAKE_KEY,
      ...(opts.withBase === false ? {} : { base: `ws://127.0.0.1:${this.server.port}` }),
      connect: (url, headers) => {
        this.tried.push(url);
        if (new URL(url).hostname !== "127.0.0.1") throw new Error("the prototype may only reach 127.0.0.1");
        const socket = new WebSocket(url, { headers } as unknown as string[]);
        const send = socket.send.bind(socket);
        socket.send = (data: Parameters<WebSocket["send"]>[0]) => {
          this.inFlight.toServer++;
          send(data);
        };
        socket.addEventListener("message", () => this.inFlight.toClient--);
        socket.addEventListener("close", () => (this.inFlight = { toServer: 0, toClient: 0 }));
        return socket;
      },
    };
  }

  micSamples(from = 0, until = Infinity): number {
    return this.got.reduce((n, g) => (g.what.kind === "mic" && g.at >= from && g.at < until ? n + g.what.samples : n), 0);
  }

  saysGot(): string[] {
    return this.got.flatMap((g) => (g.what.kind === "say" ? [g.what.text] : []));
  }

  cancels(): (string | undefined)[] {
    return this.got.flatMap((g) => (g.what.kind === "cancel" ? [g.what.ref] : []));
  }

  seeds(): LiveSeed[][] {
    return this.got.flatMap((g) => (g.what.kind === "setup" ? [g.what.seed] : []));
  }

  userStart(): string {
    const item = `item${++this.items}`;
    this.send(this.dialect.userStart(item));
    return item;
  }

  userWords(item: string, soFar: string, piece: string): void {
    this.send(this.dialect.userWords(item, soFar, piece));
  }

  userEnd(item: string, text: string, opts: { smuggled?: string; asks?: boolean } = {}): void {
    this.send(this.dialect.userEnd(item));
    this.send(this.dialect.userFinal(item, text));
    if (opts.asks !== false) this.send(this.dialect.wantsAnswer(opts.smuggled));
  }

  userSays(text: string, opts: { smuggled?: string; asks?: boolean } = {}): void {
    const item = this.userStart();
    this.userWords(item, text, text);
    this.userEnd(item, text, opts);
  }

  reply(r: Reply): string {
    const conn = this.conns.at(-1);
    const ref = `r${++this.refs}`;
    if (!conn?.open) return ref;
    const playing: Playing = { ...r, ref, cancelled: false };
    this.later(r.after ?? 0, () => {
      if (this.dialect.parallel) return this.play(conn, playing);
      conn.queue.push(playing);
      this.next(conn);
    });
    return ref;
  }

  own(words: string, ms: number, more: Partial<Reply> = {}): string {
    return this.reply({ words, ms, mark: OWN, pace: "burst", ...more });
  }

  usage(usd: number): void {
    this.send(this.dialect.usage(usd));
  }

  expire(): void {
    this.send(this.dialect.expired());
    this.drop();
  }

  drop(): void {
    this.conns.at(-1)?.ws.terminate();
  }

  raw(frame: Record<string, unknown>): void {
    this.send([frame]);
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearTimeout(t);
    await this.server.stop(true);
  }

  private message(n: number, frame: Record<string, unknown>): void {
    const conn = this.conns[n];
    if (!conn) return;
    const what = this.dialect.read(frame);
    this.got.push({ at: Date.now(), conn: n, what });
    if (what.kind === "setup" && !conn.up) {
      conn.up = true;
      this.send(this.dialect.hello(Date.now() + this.expiresInMs), conn);
    }
    if (what.kind === "cancel" && !this.ignoreCancel) this.cancel(conn, what.ref);
    if (what.kind === "say") {
      this.send(this.dialect.accepted(), conn);
      const given = this.answer(what, ++this.says);
      for (const r of given === undefined ? [] : Array.isArray(given) ? (given as Reply[]) : [given as Reply]) this.reply({ mark: OURS, tag: what.tag, after: this.sayLatencyMs, pace: "fast", ...r });
    }
  }

  private cancel(conn: Conn, ref: string | undefined): void {
    const target = ref === undefined ? conn.playing : [conn.playing, ...conn.queue, ...this.parallel].find((p) => p?.ref === ref);
    if (target) target.cancelled = true;
  }

  private readonly parallel = new Set<Playing>();

  private next(conn: Conn): void {
    if (conn.playing) return;
    conn.playing = conn.queue.shift();
    if (conn.playing) this.play(conn, conn.playing);
  }

  private play(conn: Conn, p: Playing): void {
    const d = this.dialect;
    this.parallel.add(p);
    const ms = p.ms ?? spokenMs(p.words);
    const chunks = Math.max(0, Math.round(ms / CHUNK_MS));
    const report = p.told ?? p.words;
    const pieces = report === "" ? [] : report.split(/(?=\s)/u);
    const order = p.order ?? "together";
    const steps: (() => void)[] = [];
    const sound = (): void => this.send(d.sound(p.ref, soundOf(p.mark ?? OURS)), conn);
    const tail = (): void => this.send(d.sound(p.ref, soundOf(OWN)), conn);
    const word = (piece: string) => (): void => this.send(d.told(p.ref, piece), conn);
    if (order === "words-first") steps.push(...pieces.map(word), ...Array.from({ length: chunks }, () => sound));
    else if (order === "sound-first") steps.push(...Array.from({ length: chunks }, () => sound), ...pieces.map(word));
    else {
      const each = Math.max(1, Math.floor(chunks / Math.max(1, pieces.length)));
      const left = [...pieces];
      for (let i = 0; i < chunks; i++) {
        if (i % each === 0 && left.length > 0) steps.push(word(left.shift()!));
        steps.push(sound);
      }
      steps.push(...left.splice(0).map(word));
    }
    if (p.tail) steps.push(word(` ${p.tail.words}`), ...Array.from({ length: Math.round(p.tail.ms / CHUNK_MS) }, () => tail));
    this.send(d.replyStart(p.ref, p.tag), conn);
    const every = EVERY[p.pace ?? "fast"];
    const finish = (status: "completed" | "cancelled"): void => {
      if (p.ends !== false) this.send(d.replyEnd(p.ref, status), conn);
      this.parallel.delete(p);
      if (conn.playing === p) conn.playing = undefined;
      if (!d.parallel) this.next(conn);
    };
    const go = (i: number): void => {
      if (p.cancelled) return finish("cancelled");
      const step = steps[i];
      if (!step) return finish("completed");
      const isSound = step === sound || step === tail;
      step();
      if (every === 0 || !isSound) go(i + 1);
      else this.later(every, () => go(i + 1));
    };
    go(0);
  }

  private later(ms: number, run: () => void): void {
    if (ms <= 0) return run();
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  private send(frames: readonly Record<string, unknown>[], conn = this.conns.at(-1)): void {
    if (!conn?.open) return;
    for (const f of frames) {
      this.sent.push({ at: Date.now(), type: String(f["type"] ?? f["event_type"]) });
      this.inFlight.toClient++;
      conn.ws.send(JSON.stringify(f));
    }
  }
}
