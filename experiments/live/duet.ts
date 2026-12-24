import type { SpokenLang } from "@agentic/voice-wire";
import { background } from "@agentic/kernel";
import { identifyLang, loadLangStats, SentenceStream } from "../../apps/daemon/domains/voice/text.js";
import { TurnTaker, TURN, type TurnWorker } from "../../apps/daemon/domains/voice/turn-taker.js";
import type { LoadConfig, TtsStream, VoiceWorker } from "../../apps/daemon/domains/voice/worker-host.js";
import { named, type Brain, type Ears, type Language, type Turn } from "./brain.js";
import type { ServerMessage } from "./wire.js";

export interface DuetOptions {
  worker: Pick<VoiceWorker, "ensureLoaded" | "vad" | "vadReset" | "turn" | "stt" | "tts">;
  brain: Pick<Brain, "answer" | "wantsTheFloor">;
  voices: LoadConfig;
  languages: readonly SpokenLang[];
  send(msg: ServerMessage): void;
  sendAudio(pcm: Int16Array): void;
  now?: () => number;
  ears?: Ears;
}

const TOO_LONG = `Gemma hears at most ${TURN.PART_S} seconds at a time. Say it in shorter pieces.`;
const DUCK_FRAMES = 2;
const UNDUCK_FRAMES = 12;

interface Spoken {
  text: string;
  at: number;
}

class Thought {
  readonly abort = new AbortController();
  readonly sentences: string[] = [];
  readonly audio: Int16Array[] = [];
  readonly spoken: Spoken[] = [];
  readonly pauseAt: number;
  parakeet = "";
  heard = "";
  lang: SpokenLang | undefined;
  id: string | undefined;
  turn: Turn | undefined;
  complete = false;
  heardAt = 0;
  sentenceAt = 0;
  voiceAt = 0;
  releasedAt = 0;
  timed = false;
  tts: TtsStream | undefined;
  private wakers: (() => void)[] = [];

  constructor(now: number) {
    this.pauseAt = now;
  }

  get dropped(): boolean {
    return this.abort.signal.aborted;
  }

  wake(): void {
    for (const w of this.wakers.splice(0)) w();
  }

  next(): Promise<void> {
    return new Promise((resolve) => this.wakers.push(resolve));
  }

  drop(): void {
    this.abort.abort();
    this.tts?.cancel();
    this.wake();
  }
}

export class Duet {
  private readonly now: () => number;
  private readonly names: readonly Language[];
  private readonly history: Turn[] = [];
  private readonly taker: TurnTaker;
  private thought: Thought | undefined;
  private speaking: Thought | undefined;
  private lang: SpokenLang | undefined;
  private loud = 0;
  private quiet = 0;
  private ducked = false;
  private barged = false;
  private closed = false;
  ears: Ears;

  constructor(private readonly opts: DuetOptions) {
    this.now = opts.now ?? Date.now;
    this.ears = opts.ears ?? "both";
    this.names = named(opts.languages);
    const worker: TurnWorker = {
      vad: async (pcm) => {
        const probs = await opts.worker.vad(pcm);
        for (const p of probs) this.duck(p);
        return probs;
      },
      vadReset: () => opts.worker.vadReset(),
      turn: (pcm) => opts.worker.turn(pcm),
      stt: (pcm) => this.hear(pcm),
    };
    this.taker = new TurnTaker({
      worker,
      now: this.now,
      langOf: (text) => this.langOf(text),
      events: {
        onState: (state) => opts.send({ type: "state", state }),
        onUserTurn: (t) => this.release(t.turnId, t.text, t.lang),
        onRetract: (id) => this.retract(id),
        onBargeIn: () => {
          this.barged = true;
          this.interrupt();
        },
        onError: (_code, message) => opts.send({ type: "error", message }),
        onTurnError: (_code, message) => opts.send({ type: "error", message }),
      },
    });
  }

  get turns(): readonly Turn[] {
    return this.history;
  }

  async load(): Promise<void> {
    await Promise.all([this.opts.worker.ensureLoaded(this.opts.voices), loadLangStats()]);
    await this.opts.worker.vadReset();
    this.opts.send({ type: "state", state: "listening" });
  }

  feed(pcm: Int16Array): void {
    if (!this.closed) this.taker.feed(pcm);
  }

  settled(): Promise<void> {
    return this.taker.settled();
  }

  close(): void {
    this.closed = true;
    this.thought?.drop();
    this.speaking?.drop();
    this.taker.dispose();
  }

  private async hear(pcm: Int16Array): Promise<{ text: string; lang: string }> {
    const overlap = this.speaking !== undefined && !this.speaking.dropped && !this.barged;
    this.barged = false;
    if (this.thought !== this.speaking) this.thought?.drop();
    const thought = new Thought(this.now());
    this.thought = thought;
    const parakeet = this.opts.worker.stt(pcm, "").then((r) => r.text.trim());
    const nothing = { text: "", lang: "" };
    if (overlap) {
      const draft = await parakeet;
      if (!draft || !(await this.opts.brain.wantsTheFloor(pcm, thought.abort.signal))) {
        if (draft) this.opts.send({ type: "nod", text: draft });
        thought.drop();
        return nothing;
      }
      if (thought.dropped) return nothing;
      this.interrupt();
    }
    const ears = this.ears;
    if (ears !== "sound") {
      thought.parakeet = await parakeet;
      if (thought.dropped) return nothing;
    }
    const heard = ears !== "sound" && !thought.parakeet ? Promise.resolve("") : this.think(thought, pcm, ears);
    heard.catch(() => undefined);
    thought.parakeet = await parakeet;
    if (!thought.parakeet) {
      thought.drop();
      return nothing;
    }
    const text = await heard;
    if (!text) thought.drop();
    return { text, lang: "" };
  }

  private think(thought: Thought, pcm: Int16Array, ears: Ears): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const splitter = new SentenceStream();
      const add = (sentences: string[]) => {
        if (sentences.length === 0) return;
        if (thought.sentences.length === 0 && thought.sentenceAt === 0) thought.sentenceAt = this.now();
        thought.sentences.push(...sentences);
        thought.wake();
      };
      thought.abort.signal.addEventListener("abort", () => resolve(""), { once: true });
      const answer = this.opts.brain
        .answer(
          pcm,
          { languages: this.names, history: [...this.history], ears, draft: thought.parakeet },
          {
            onLanguage: (name) => (thought.lang = this.opts.languages[this.names.findIndex((l) => l.name === name)]),
            onHeard: (text) => {
              thought.heard = text;
              thought.heardAt = this.now();
              resolve(text);
              if (text && !thought.dropped) background(this.speak(thought), "live");
            },
            onReply: (delta) => add(splitter.push(delta)),
          },
          thought.abort.signal,
        )
        .then(
          () => {
            add(splitter.endRound());
            resolve(thought.heard);
          },
          (err: unknown) => {
            if (thought.dropped) return;
            const message = err instanceof Error ? err.message : String(err);
            if (thought.heardAt === 0) reject(new Error(message));
            else this.opts.send({ type: "error", message });
          },
        )
        .finally(() => {
          thought.complete = true;
          thought.wake();
        });
      background(answer, "live");
    });
  }

  private async speak(thought: Thought): Promise<void> {
    try {
      for (;;) {
        while (thought.sentences.length === 0 && !thought.complete && !thought.dropped) await thought.next();
        const sentence = thought.sentences.shift();
        if (thought.dropped || sentence === undefined) break;
        const lang = thought.lang ?? this.langOf(sentence);
        let first = true;
        thought.tts = this.opts.worker.tts(sentence, lang, (pcm) => {
          if (thought.dropped) return;
          if (thought.voiceAt === 0) thought.voiceAt = this.now();
          if (first) thought.audio.push(new Int16Array(0));
          first = false;
          thought.audio.push(pcm);
          if (thought.id !== undefined) this.play(thought);
        });
        thought.spoken.push({ text: sentence, at: Infinity });
        await thought.tts.done;
      }
      while (thought.id === undefined && !thought.dropped) await thought.next();
      if (!thought.dropped) this.play(thought);
    } catch (err) {
      if (!thought.dropped) this.opts.send({ type: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      this.finish(thought);
    }
  }

  private play(thought: Thought): void {
    for (const pcm of thought.audio.splice(0)) {
      if (pcm.length === 0) {
        const sentence = thought.spoken.find((s) => s.at === Infinity);
        if (!sentence) continue;
        sentence.at = Math.max(this.now(), this.taker.playbackEndsAt);
        this.opts.send({ type: "engine", id: thought.id ?? "", text: sentence.text });
        this.record(thought, Infinity);
        continue;
      }
      this.opts.sendAudio(pcm);
      this.taker.addPlayback(pcm.length);
    }
    if (thought.voiceAt > 0 && !thought.timed && thought.id !== undefined) {
      thought.timed = true;
      const since = (at: number) => Math.round(at - thought.pauseAt + TURN.PAUSE_S * 1000);
      this.opts.send({
        type: "timing",
        id: thought.id,
        timing: {
          heardMs: since(thought.heardAt),
          sentenceMs: since(thought.sentenceAt),
          voiceMs: since(thought.voiceAt),
          releasedMs: since(Math.max(thought.releasedAt, thought.voiceAt)),
        },
      });
    }
  }

  private finish(thought: Thought): void {
    if (thought.id === undefined || this.closed) return;
    const wait = thought.dropped ? 0 : Math.max(0, this.taker.playbackEndsAt - this.now());
    this.taker.endReply(thought.id);
    setTimeout(() => {
      if (this.speaking === thought && this.now() >= this.taker.playbackEndsAt) this.speaking = undefined;
      if (!this.closed) this.taker.tick();
    }, wait + 1);
  }

  private release(id: string, text: string, lang: SpokenLang): void {
    const thought = this.thought;
    if (!thought || thought.dropped || thought.heard !== text) {
      if (thought && !thought.dropped) this.opts.send({ type: "error", message: TOO_LONG });
      this.taker.endReply(id);
      return;
    }
    this.lang = lang;
    thought.id = id;
    thought.releasedAt = this.now();
    thought.turn = { lang: this.names.find((l) => l.code === lang)?.name ?? lang, user: text, engine: "" };
    this.history.push(thought.turn);
    this.speaking = thought;
    this.opts.send({ type: "user", id, heard: { engine: text, parakeet: thought.parakeet }, lang });
    this.taker.beginReply(id);
    this.play(thought);
    thought.wake();
  }

  private retract(id: string): void {
    const thought = [this.speaking, this.thought].find((t) => t?.id === id);
    if (thought?.turn) this.history.splice(this.history.indexOf(thought.turn), 1);
    thought?.drop();
    this.speaking = undefined;
    this.opts.send({ type: "retracted", id });
    this.opts.send({ type: "flush" });
  }

  private interrupt(): void {
    const thought = this.speaking;
    this.speaking = undefined;
    if (thought) {
      this.record(thought, this.now());
      thought.drop();
    }
    this.taker.stopPlayback();
    this.opts.send({ type: "flush" });
  }

  private record(thought: Thought, until: number): void {
    if (thought.turn) thought.turn.engine = thought.spoken.filter((s) => s.at < until).map((s) => s.text).join(" ");
  }

  private duck(p: number): void {
    this.loud = p > TURN.START_PROB ? this.loud + 1 : 0;
    this.quiet = p > TURN.STAY_PROB ? 0 : this.quiet + 1;
    const on = this.ducked ? this.quiet < UNDUCK_FRAMES : this.loud >= DUCK_FRAMES && this.speaking !== undefined;
    if (on === this.ducked) return;
    this.ducked = on;
    this.opts.send({ type: "duck", on });
  }

  private langOf(text: string): SpokenLang {
    return identifyLang(text, [this.lang, ...this.opts.languages]);
  }
}
