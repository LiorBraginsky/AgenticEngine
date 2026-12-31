import { ENGINE_CONNECTOR_ID, PendingApprovals, type ApprovalGatePort, type ConnectorToolPort } from "../../apps/daemon/domains/connectors/index.js";
import type { ModelClient, ModelEvent } from "../../apps/daemon/domains/models/index.js";
import { createLlmAgentProvider, type EngineToolPort } from "../../apps/daemon/domains/providers/index.js";
import type { ProviderSessionState } from "../../apps/daemon/domains/providers/provider.js";
import { EndConversationTool } from "../../apps/daemon/domains/voice/end-conversation-tool.js";
import { VoiceHub } from "../../apps/daemon/domains/voice/hub.js";
import { ReplyTap } from "../../apps/daemon/domains/voice/reply-tap.js";
import { DEFAULT_VOICE_SETTINGS } from "../../apps/daemon/domains/voice/voice-session.js";
import type { VoiceSettings } from "../../apps/daemon/domains/voice/session-deps.js";
import type { ServerMessage } from "../../packages/voice-wire/src/index.js";
import { DIALECTS, type Row } from "./fake/dialects.js";
import { FakeVendor, OWN } from "./fake/server.js";
import type { GateRules } from "./gate.js";
import type { LiveAdapter, LiveGuarantees, LiveLimits, SaidHow, SayClass } from "./live.js";
import { LiveTalk, type TalkEvent } from "./talk.js";
import type { EchoRules } from "./turns.js";
import { LiveVoiceWorker } from "./worker.js";

export const THREAD = "thread-1";
export const TEXT = (delta: string): ModelEvent => ({ type: "text", delta });
export const CALL = (name: string, input: unknown = {}): ModelEvent => ({ type: "tool_call", call: { id: `call-${name}`, name, input } });
export const DONE = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
export const says = (...sentences: string[]): Round => [TEXT(sentences.join(" ")), DONE("end")];
export type Round = readonly (ModelEvent | Promise<unknown>)[];

export interface BenchOptions {
  rules?: GateRules;
  echo?: EchoRules;
  brain?: readonly Round[];
  settings?: Partial<VoiceSettings>;
  left?: () => number | undefined;
  slowTool?: () => Promise<string>;
  guarantees?: Partial<LiveGuarantees>;
  limits?: Partial<LiveLimits>;
  waiting?: (now: number) => boolean;
  langs?: readonly string[];
  autoBrain?: boolean;
  before?: (vendor: FakeVendor) => void;
  mayConsent?: boolean;
  adapter?: LiveAdapter;
}

interface Segment {
  full: number;
  mark: number;
  at: number;
  end: number;
}

export async function idle(vendor: FakeVendor): Promise<void> {
  for (let calm = 0, spins = 0; calm < 4 && spins < 50_000; spins++) {
    await new Promise((r) => setImmediate(r));
    calm = vendor.inFlight.toClient <= 0 && vendor.inFlight.toServer <= 0 ? calm + 1 : 0;
  }
}

export class Bench {
  readonly vendor: FakeVendor;
  readonly out: (ServerMessage & { at: number })[] = [];
  readonly events: (TalkEvent & { at: number })[] = [];
  readonly saidHow: { text: string; must: SayClass; how: SaidHow }[] = [];
  readonly store: string[] = [];
  readonly heardByBrain: string[] = [];
  readonly toolRuns: string[] = [];
  readonly echoes: number[] = [];
  readonly speaker: Segment[] = [];
  readonly worker: LiveVoiceWorker;
  readonly hub: VoiceHub;
  readonly pending = new PendingApprovals();
  readonly approvals: ApprovalGatePort;
  private readonly ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" ? this.message(JSON.parse(d) as ServerMessage) : this.audio(d), 1) };
  private readonly tap = new ReplyTap();
  private readonly rounds: Round[];
  private state: ProviderSessionState | undefined;
  private sessions = 0;
  private spoken = true;
  private readonly provider: ReturnType<typeof createLlmAgentProvider>;

  constructor(
    readonly row: Row,
    private readonly o: BenchOptions,
    private readonly pass: (ms: number) => void | Promise<void>,
  ) {
    this.vendor = new FakeVendor(DIALECTS[row]);
    o.before?.(this.vendor);
    this.rounds = [...(o.brain ?? [])];
    const own = o.adapter ?? DIALECTS[row].adapter;
    const adapter = { ...own, guarantees: { ...own.guarantees, ...o.guarantees }, limits: { ...own.limits, ...o.limits } };
    this.approvals = {
      pending: this.pending,
      run: async (a) => {
        this.toolRuns.push(a.toolName);
        return { ok: true, result: { content: [{ type: "text", text: "sent" }] } };
      },
    };
    this.worker = new LiveVoiceWorker(
      () => {
        const talk = new LiveTalk({ adapter, call: this.vendor.call(), label: `Live (${row})`, ...(o.rules ? { rules: o.rules } : {}), ...(o.left ? { left: o.left } : {}) });
        const open = talk.open.bind(talk);
        talk.open = (on, langs) => open((ev) => {
          this.events.push({ ...ev, at: Date.now() });
          on(ev);
        }, langs);
        return talk;
      },
      {
        phraseQuietMs: adapter.limits.phraseQuietMs,
        ...(o.echo ? { echo: o.echo } : {}),
        waiting: () => (o.waiting ?? ((now) => this.pending.waitsForWords(THREAD, now)))(Date.now()),
        onSaid: (text, must, how) => this.saidHow.push({ text, must, how }),
        onEchoDropped: (ms) => this.echoes.push(ms),
      },
    );
    if (o.mayConsent) {
      const turns = this.worker.turns.bind(this.worker);
      this.worker.turns = (opts) => turns({ ...opts, events: { ...opts.events, onUserTurn: ({ noConsent, ...turn }, voice) => opts.events.onUserTurn(noConsent ? turn : { ...turn }, voice) } });
    }
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, added: ["en"], ...o.settings };
    this.hub = new VoiceHub({ createWorker: () => this.worker, settings: () => settings, replies: this.tap, idleMs: 0, interim: true });
    const end = new EndConversationTool(this.hub);
    const slow: EngineToolPort = {
      tools: () => [...end.tools(), ...(o.slowTool ? [{ name: "slow_tool", description: "slow", inputSchema: { type: "object" } }] : [])],
      handles: (name) => end.handles(name) || name === "slow_tool",
      call: async (name, input, turn) => (name === "slow_tool" ? { content: await o.slowTool!() } : end.call(name, input, turn)),
    };
    const connectors: ConnectorToolPort = {
      hasEnabledConnectors: () => true,
      listTools: async () => [{ connectorId: "mail", connectorName: "Mail", tools: [{ name: "send", inputSchema: { type: "object" }, readOnly: false, modelVisible: true, policy: "ask" }] }],
      callTool: async (_id, name) => {
        this.toolRuns.push(name);
        return { content: [] };
      },
      readResource: async () => ({ contents: [] }),
      approvals: this.approvals,
    };
    const client: ModelClient = { ref: { provider: "scripted", model: "m" }, capabilities: { tools: true, streaming: true, promptCaching: false }, stream: () => this.stream() };
    this.provider = createLlmAgentProvider({ id: "scripted", model: client, connectorToolPort: connectors, engineToolPort: slow });
  }

  private async *stream(): AsyncGenerator<ModelEvent> {
    for (const step of this.rounds.shift() ?? says("")) {
      if (step instanceof Promise) await step;
      else yield step;
    }
  }

  async start(): Promise<this> {
    this.client({ type: "voice_start", reply_lang: "en" });
    await idle(this.vendor);
    await this.until(() => this.vendor.openSockets > 0 || this.events.some((e) => e.kind === "ended"));
    return this;
  }

  client(msg: object): void {
    this.hub.message(this.ws, JSON.stringify(msg));
  }

  mic(ms = 100): void {
    this.hub.message(this.ws, new Uint8Array(new Int16Array(16 * ms).fill(500).buffer));
  }

  async advance(ms: number, step = 50, each?: () => void): Promise<void> {
    for (let left = ms; left > 0; left -= step) {
      each?.();
      await this.pass(Math.min(step, left));
      await idle(this.vendor);
    }
  }

  async until(ok: () => boolean, most = 30_000): Promise<void> {
    for (let t = 0; !ok() && t < most; t += 50) await this.advance(50);
    if (!ok()) throw new Error(`never happened within ${most} ms`);
  }

  async user(text: string, opts: Parameters<FakeVendor["userSays"]>[1] = {}): Promise<void> {
    const before = this.count("user_turn");
    this.vendor.userSays(text, opts);
    await this.until(() => this.count("user_turn") > before);
  }

  of<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage & { at: number }, { type: T }>[] {
    return this.out.filter((m) => m.type === type) as unknown as Extract<ServerMessage & { at: number }, { type: T }>[];
  }

  count(type: ServerMessage["type"]): number {
    return this.of(type).length;
  }

  sentMs(mark: number): number {
    return this.speaker.filter((s) => s.mark === mark).reduce((n, s) => n + s.full, 0);
  }

  heardMs(mark: number): number {
    return this.speaker.filter((s) => s.mark === mark).reduce((n, s) => n + Math.max(0, s.end - s.at), 0);
  }

  get ownSent(): number {
    return this.sentMs(OWN);
  }

  dropped(why?: string): { ms: number; stretches: number } {
    const all = this.events.flatMap((e) => (e.kind === "dropped" && (why === undefined || e.why === why) ? [e] : []));
    return { ms: Math.round(all.reduce((n, e) => n + e.ms, 0)), stretches: new Set(all.map((e) => e.ref)).size };
  }

  press(): Promise<unknown> {
    const card = this.pending.forThread(THREAD)[0];
    const taken = card && this.pending.take(card.id);
    return taken ? this.approvals.run(taken, 1_000) : Promise.resolve(undefined);
  }

  async stop(): Promise<{ sockets: number }> {
    this.hub.close(this.ws);
    this.hub.stop();
    this.tap.clear();
    await idle(this.vendor);
    const sockets = this.vendor.openSockets;
    await this.vendor.stop();
    return { sockets };
  }

  private audio(bytes: Uint8Array): void {
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
    const mark = pcm[0] ?? 0;
    const full = pcm.length / 24;
    const at = Math.max(Date.now(), this.speaker.at(-1)?.end ?? 0);
    this.speaker.push({ mark, at, end: at + full, full });
  }

  private message(m: ServerMessage): void {
    this.out.push({ ...m, at: Date.now() });
    if (m.type === "barge_in") {
      for (const s of this.speaker) s.end = Math.max(s.at, Math.min(s.end, Date.now()));
      for (const s of this.speaker) if (s.at > Date.now()) s.at = s.end = Date.now();
      queueMicrotask(() => this.client({ type: "playback_stopped" }));
    }
    if (m.type === "user_turn" && this.o.autoBrain !== false) void this.think(m.turn_id, m.text);
  }

  private async think(turnId: string, text: string): Promise<void> {
    const id = `c${++this.sessions}`;
    this.heardByBrain.push(text);
    queueMicrotask(() => this.client({ type: "turn_link", turn_id: turnId, client_session_id: id }));
    const r = await this.provider.advance(this.state, { type: "session_start", trigger: "user", text, client_session_id: id }, {
      threadId: THREAD,
      clientSessionId: id,
      onReplyText: (ev) => this.tap.publish(id, ev),
      turnKept: () => this.hub.turnKept(id),
      input: () => this.hub.inputOf(id),
      spokenFrom: () => this.hub.spokenFrom(id),
      language: () => this.hub.languageOf(id),
    });
    if (!r.ok || r.finalText === undefined) return;
    this.state = r.nextState;
    this.store.push(r.finalText);
    if (this.spoken) this.client({ type: "speak", turn_id: turnId, text: r.finalText });
  }
}

export { ENGINE_CONNECTOR_ID };
