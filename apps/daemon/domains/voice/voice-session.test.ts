import { afterEach, beforeAll, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import type { ServerMessage, SpokenLang } from "@agentic/voice-wire";
import { VAD_FRAME } from "./turn-taker.js";
import { VoiceApprovals } from "../bridge/approvals.js";
import type { AnnounceResult } from "./speech-job.js";
import type { BridgeLink, VoiceSessionDeps, VoiceSettings } from "./session-deps.js";
import { FATE_WAIT_MAX_MS, VOICE_OFF_CLOSE_CODE, VoiceHub, voiceHubOptionsFromEnv } from "./hub.js";
import { ReplyTap } from "./reply-tap.js";
import { DEFAULT_VOICE_SETTINGS, MAX_MIC_FRAME_BYTES, MAX_QUEUED_ANNOUNCE_SENTENCES, VoiceSession } from "./voice-session.js";
import { loadLangStats } from "./text.js";
import type { CloudVoice } from "./cloud-worker.js";
import { VoiceWorkerError, type LoadConfig, type TtsStream, type VoiceWorker, type WorkerEvent } from "./worker-host.js";

class FakeWorker implements VoiceWorker {
  exited = false;
  pid = 1;
  loads: LoadConfig[] = [];
  vadCalls = 0;
  ttsCancelled = 0;
  ttsTexts: string[] = [];
  ttsLangs: SpokenLang[] = [];
  ttsSpeeds: (string | undefined)[] = [];
  ttsVoices: (SpokenLang | undefined)[] = [];
  ttsBroken = false;
  warm?: (lang: SpokenLang) => void;
  private listeners = new Set<(ev: WorkerEvent) => void>();
  private leftover = 0;
  private openTts: { onChunk: (pcm: Int16Array) => void; finish: () => void }[] = [];

  async ensureLoaded(cfg: LoadConfig): Promise<void> {
    this.loads.push(cfg);
    this.emit({ ev: "loading", model: cfg.stt });
  }
  async vad(pcm: Int16Array): Promise<number[]> {
    this.vadCalls++;
    const total = this.leftover + pcm.length;
    const n = Math.floor(total / VAD_FRAME);
    this.leftover = total - n * VAD_FRAME;
    return Array.from({ length: n }, () => (pcm[0] ?? 0) / 10000);
  }
  vadResets = 0;
  async vadReset(): Promise<void> {
    this.vadResets++;
    this.leftover = 0;
  }
  async turn(): Promise<number> {
    return 0.95;
  }
  async voices(): Promise<Float32Array[]> {
    return [];
  }
  heard = { text: "hello", lang: "en" };
  sttPriors: string[] = [];
  async stt(_pcm: Int16Array, prior: string): Promise<{ text: string; lang: string }> {
    this.sttPriors.push(prior);
    return this.heard;
  }
  tts(text: string, lang: SpokenLang, onChunk: (pcm: Int16Array) => void, speed?: string, voiceOf?: SpokenLang): TtsStream {
    this.ttsVoices.push(voiceOf);
    this.ttsTexts.push(text);
    this.ttsSpeeds.push(speed);
    this.ttsLangs.push(lang);
    if (this.ttsBroken) {
      const done = Promise.reject(new VoiceWorkerError("worker_error", "voice worker tts failed: tts failed (RuntimeError)"));
      done.catch(() => undefined);
      return { done, cancel: () => undefined };
    }
    let finish: () => void = () => undefined;
    const done = new Promise<void>((r) => (finish = r));
    this.openTts.push({ onChunk, finish });
    return {
      done,
      cancel: () => {
        this.ttsCancelled++;
        finish();
      },
    };
  }
  finishTts(): void {
    this.openTts.shift()?.finish();
  }
  chunk(samples: number): void {
    for (const t of this.openTts) t.onChunk(new Int16Array(samples));
  }
  onEvent(l: (ev: WorkerEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(ev: WorkerEvent): void {
    for (const l of this.listeners) l(ev);
  }
  async dispose(): Promise<void> {
    this.exited = true;
  }
}

const sessions: VoiceSession[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.close();
});

function setup(
  acquire?: () => VoiceWorker,
  settings: VoiceSettings = DEFAULT_VOICE_SETTINGS,
  replies?: ReplyTap,
  extra: Pick<VoiceSessionDeps, "interim" | "now" | "bridge" | "card" | "trace" | "lastReplies"> = {},
) {
  const worker = new FakeWorker();
  const out: ServerMessage[] = [];
  const log: string[] = [];
  let audio = 0;
  const session = new VoiceSession({
    send: (m) => {
      out.push(m);
      log.push(m.type);
    },
    sendAudio: (b) => {
      audio += b.byteLength;
      log.push("audio");
    },
    ...extra,
    acquireWorker: acquire ?? (() => worker),
    settings: () => settings,
    ...(replies ? { replies } : {}),
  });
  sessions.push(session);
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await session.turnTaker?.settled();
      await Promise.resolve();
    }
  };
  const mic = (amp: number, frames: number) =>
    session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
  return { worker, out, log, session, flush, mic, audio: () => audio };
}

beforeAll(loadLangStats);

describe("VoiceSession", () => {
  test("worker unavailable → voice_error + state error, the session keeps going", async () => {
    const t = setup(() => {
      throw new VoiceWorkerError("worker_unavailable", "voice worker cannot start: install uv: brew install uv");
    });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(t.out).toContainEqual(expect.objectContaining({ type: "voice_error", code: "worker_unavailable" }));
    expect(t.out.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "worker_unavailable" });
    t.session.handleText("not json");
    t.session.handleText(JSON.stringify({ type: "nope" }));
  });

  test("audio before voice_start and oversized frames are dropped", async () => {
    const t = setup();
    t.mic(9000, 4);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    expect(t.out.map((m) => m.type === "voice_state" && m.state)).toEqual(["loading", "loading", "listening"]);
    t.session.handleBinary(new Uint8Array(MAX_MIC_FRAME_BYTES + 2));
    await t.flush();
    expect(t.worker.vadCalls).toBe(0);
  });

  test("the worker dying mid-session is reported as worker_crashed", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.worker.exited = true;
    t.worker.emit({ ev: "exited" });
    expect(t.out).toContainEqual(expect.objectContaining({ type: "voice_error", code: "worker_crashed" }));
    expect(t.out.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "worker_crashed" });
  });

  test("barge-in while speaking cancels the tts, sends barge_in, then speak_done", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn");
    expect(turn).toBeDefined();
    const id = (turn as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "One. Two. Three." }));
    await t.flush();
    t.worker.chunk(24000 * 5);
    expect(t.audio()).toBe(24000 * 5 * 2);
    expect(t.out).toContainEqual({ type: "voice_state", state: "speaking" });
    t.mic(9000, 16);
    await t.flush();
    expect(t.out).toContainEqual({ type: "barge_in" });
    expect(t.worker.ttsCancelled).toBe(1);
    expect(t.out.at(-1)).toEqual({ type: "speak_done", turn_id: id });
    const before = t.out.length;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Again." }));
    await t.flush();
    expect(t.out.slice(before).some((m) => m.type === "speak_started")).toBe(false);
  });
});

describe("VoiceSession — continuation gate (a pause inside a phrase)", () => {
  test("the user goes on while the half's reply speaks: it stops, the turn is taken back, its brain hears false", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const id = (t.out.find((m) => m.type === "user_turn") as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "half" }));
    const fate = t.session.gate.kept("half");
    expect(fate).toBeDefined();
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "What should I remind you about?" }));
    await t.flush();
    t.worker.chunk(24000 * 2);
    expect(t.out).toContainEqual({ type: "voice_state", state: "speaking" });
    t.mic(9000, 16);
    await t.flush();
    expect(await fate).toBe(false);
    expect(t.out).toContainEqual({ type: "turn_retracted", turn_id: id });
    expect(t.out).toContainEqual({ type: "barge_in" });
    expect(t.worker.ttsCancelled).toBe(1);
    t.mic(0, 40);
    await t.flush();
    const turns = t.out.filter((m) => m.type === "user_turn");
    expect(turns).toHaveLength(2);
  });

  test("a brain session no spoken turn is linked to (typed) is not gated; a waiting one may act when voice stops", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    expect(t.session.gate.kept("typed")).toBeUndefined();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const id = (t.out.find((m) => m.type === "user_turn") as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "c1" }));
    const fate = t.session.gate.kept("c1");
    t.session.close();
    expect(await fate).toBe(true);
  });
});

describe("VoiceSession — a turn the person asked for with a button", () => {
  const asked = async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: "ask-1", client_session_id: "c1" }));
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: "ask-1", text: "Bear is cheaper." }));
    await t.flush();
    return t;
  };

  test("its reply is spoken, and the person can talk over it", async () => {
    const t = await asked();
    expect(t.out).toContainEqual({ type: "speak_text", turn_id: "ask-1", text: "Bear is cheaper." });
    t.worker.chunk(24000 * 2);
    expect(t.out).toContainEqual({ type: "voice_state", state: "speaking" });
    t.mic(9000, 16);
    await t.flush();
    expect(t.out).toContainEqual({ type: "barge_in" });
  });

  test("with the microphone muted, a second question asked while Engine talks is spoken too", async () => {
    const t = await asked();
    t.worker.chunk(24000 * 2);
    t.session.handleText(JSON.stringify({ type: "mute", muted: true }));
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: "ask-2", client_session_id: "c2" }));
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: "ask-2", text: "The trip is planned." }));
    await t.flush();
    expect(t.out).toContainEqual({ type: "speak_text", turn_id: "ask-2", text: "The trip is planned." });
  });

  test("a reply to a turn that nobody asked for is still not spoken", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: "other-1", client_session_id: "c1" }));
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: "other-1", text: "Bear is cheaper." }));
    await t.flush();
    expect(t.out.some((m) => m.type === "speak_text")).toBe(false);
  });
});

describe("VoiceSession — reply language", () => {
  const spokenLang = async (overlay: string, setting: VoiceSettings["replyLang"]) => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, replyLang: setting });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: overlay }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn") as { turn_id: string };
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Добре." }));
    await t.flush();
    return (t.out.find((m) => m.type === "speak_started") as { lang: string }).lang;
  };

  test("overlay 'auto' defers to the settings screen's reply language", async () => {
    expect(await spokenLang("auto", "uk")).toBe("uk");
  });

  test("an explicit overlay choice wins over the setting; both auto → the language of the reply", async () => {
    expect(await spokenLang("ru", "uk")).toBe("ru");
    expect(await spokenLang("auto", "auto")).toBe("uk");
  });

  const exchange = async (t: ReturnType<typeof setup>, heard: { text: string; lang: string }, reply: string) => {
    t.worker.heard = heard;
    const turns = () => t.out.filter((m) => m.type === "user_turn") as { turn_id: string }[];
    const before = turns().length;
    const spokenBefore = t.worker.ttsLangs.length;
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    expect(turns().length).toBe(before + 1);
    const turnId = turns().at(-1)!.turn_id;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: turnId, text: reply }));
    const doneCount = () => t.out.filter((m) => m.type === "speak_done").length;
    const done = doneCount();
    for (let i = 0; i < 20 && doneCount() === done; i++) {
      await t.flush();
      t.worker.finishTts();
    }
    expect(doneCount()).toBe(done + 1);
    t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
    await t.flush();
    return t.worker.ttsLangs.slice(spokenBefore);
  };

  test("auto: the voice follows a language switch in the middle of a conversation", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Привіт, як справи?", lang: "uk" }, "Привіт! Усе добре.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "Let's switch to English", lang: "en" }, "Sure, English it is.")).toEqual(["en"]);
    expect(await exchange(t, { text: "А теперь по-русски, ещё раз", lang: "ru" }, "Хорошо, говорю по-русски.")).toEqual(["ru"]);
    expect(await exchange(t, { text: "Повертаємось до української", lang: "uk" }, "Гаразд, повертаємось.")).toEqual(["uk"]);
  });

  test("auto: the text of the reply decides, not how the turn was heard; a reply whose letters do not tell keeps the conversation's language", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Привет как дела", lang: "uk" }, "Всё хорошо, это я.")).toEqual(["ru"]);
    expect(await exchange(t, { text: "Привет", lang: "ru" }, "Привет.")).toEqual(["ru"]);
  });

  test("auto: uk → en → ru in one conversation: the first Russian reply is Russian from its first sentence", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Привіт, як справи?", lang: "uk" }, "Привіт! Усе добре.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "Let's switch to English", lang: "en" }, "Sure, English it is.")).toEqual(["en"]);
    const reply = "Конечно, давай поговорим по-русски. Чем могу помочь?";
    expect(await exchange(t, { text: "Давай поговоримо по руськи", lang: "uk" }, reply)).toEqual(["ru", "ru"]);
    expect(t.session.spokenLang).toBe("ru");
  });

  test("auto: a sentence that could be either language gets the one the conversation was in before", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привіт, як справи?", lang: "uk" }, "Привіт! Усе добре.");
    expect(await exchange(t, { text: "ok", lang: "en" }, "Готово.")).toEqual(["uk"]);
    await exchange(t, { text: "А теперь по-русски", lang: "ru" }, "Хорошо, говорю по-русски.");
    expect(await exchange(t, { text: "ok", lang: "en" }, "Готово.")).toEqual(["ru"]);
  });

  test("auto: an STT that names no language: the transcript tells it, and the conversation where it does not", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привет, давай поговорим по-русски", lang: "" }, "Хорошо.");
    expect(t.session.spokenLang).toBe("ru");
    expect(t.worker.sttPriors.at(-1)).toBe("");
    await exchange(t, { text: "Давай", lang: "" }, "Давай.");
    expect(t.session.spokenLang).toBe("ru");
    expect(t.worker.sttPriors.at(-1)).toBe("ru");
    await exchange(t, { text: "А тепер українською, будь ласка", lang: "" }, "Гаразд, говорю українською.");
    expect(t.session.spokenLang).toBe("uk");
  });

  test("auto: phrases heard in another language move neither the hearing nor the voice until a reply is in that language", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привіт, як у тебе справи?", lang: "uk" }, "Привіт! Усе добре.");
    expect(await exchange(t, { text: "Слушай, а какая сегодня погода", lang: "ru" }, "Готово.")).toEqual(["uk"]);
    expect(await exchange(t, { text: "Покажи мне мои задачи", lang: "ru" }, "Готово.")).toEqual(["uk"]);
    expect(t.session.spokenLang).toBe("uk");
    expect(t.worker.sttPriors.slice(1)).toEqual(["uk", "uk"]);
    await exchange(t, { text: "Давай по-русски", lang: "ru" }, "Хорошо, говорю по-русски.");
    expect(t.session.spokenLang).toBe("ru");
  });

  const MIXED = ["Да, я тут и слышу тебя.", "Завтра буде тепло, без дощу.", "Привіт! Усе добре, а як ти?"];

  test("auto: a voice conversation goes on in the language of the conversation before it, whatever its first phrase was heard as", async () => {
    const t = setup(undefined, undefined, undefined, { lastReplies: () => MIXED });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Слушай, а какая сегодня погода", lang: "ru" }, "Готово.")).toEqual(["uk"]);
    expect(t.worker.sttPriors).toEqual(["uk"]);
    expect(t.session.spokenLang).toBe("uk");
  });

  const held = async (extra: { reply_lang?: string } = {}, replies?: string[]) => {
    const t = setup(undefined, undefined, undefined, replies ? { lastReplies: () => replies } : {});
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto", ...extra }));
    await t.flush();
    return t;
  };

  for (const [asked, reply] of [
    ["Давай говорить по-русски", "Хорошо, давай на русском. Как дела?"],
    ["Да, давай", "Хорошо, продолжим на русском. Завтра в Киеве тепло и сухо."],
  ] as const) {
    test(`auto: "${asked}" changes the language, also when a later sentence could be either`, async () => {
      const t = await held({}, MIXED);
      expect(await exchange(t, { text: asked, lang: "ru" }, reply)).toEqual(["ru", "ru"]);
      expect(t.session.spokenLang).toBe("ru");
    });
  }

  for (const [asked, reply] of [["Як англійською добрий ранок?", "Good morning."], ["Яка пісня зараз грає?", "Bohemian Rhapsody."]] as const) {
    test(`auto: the answer "${reply}" is a quote, the conversation stays where it was`, async () => {
      const t = await held({}, MIXED);
      await exchange(t, { text: asked, lang: "uk" }, reply);
      expect(t.session.spokenLang).toBe("uk");
      await exchange(t, { text: "Дякую, а що далі", lang: "uk" }, "Далі зустріч о третій.");
      expect(t.session.spokenLang).toBe("uk");
    });
  }

  test("auto: an offer to change language that was stopped while it played is made again, one heard to its end is not", async () => {
    const offers: unknown[] = [];
    let now = 0;
    for (const stopped of [true, false]) {
      const t = setup(undefined, undefined, new ReplyTap(), { now: () => now, lastReplies: () => MIXED });
      t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
      await t.flush();
      let n = 0;
      const say = async (text: string): Promise<unknown> => {
        now += 60_000;
        t.worker.heard = { text, lang: "ru" };
        t.mic(9000, 16);
        t.mic(0, 10);
        await t.flush();
        const turn = t.out.filter((m) => m.type === "user_turn").at(-1) as { turn_id: string };
        const id = `c${++n}`;
        t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: id }));
        const offer = t.session.languageOf(id)?.offer;
        t.session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Перейдемо на російську мову?" }));
        await t.flush();
        if (stopped) t.worker.chunk(24000 * 30);
        t.worker.finishTts();
        await t.flush();
        t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
        return offer;
      };
      offers.push([await say("Слушай, а какая сегодня погода"), await say("Покажи мне мои задачи"), await say("Открой мне сегодняшнюю почту")]);
    }
    expect(offers).toStrictEqual([[undefined, "ru", "ru"], [undefined, "ru", undefined]]);
  });

  test("auto: asked to change language, one sentence is enough of an answer", async () => {
    const t = await held({}, MIXED.slice(1));
    await exchange(t, { text: "Давай говорити російською", lang: "uk" }, "Хорошо, говорю по-русски.");
    await exchange(t, { text: "Какая сегодня погода там", lang: "ru" }, "Готово.");
    expect(t.session.spokenLang).toBe("ru");
  });

  test("auto: a mail read aloud in another language leaves the conversation where it was", async () => {
    for (const reply of ["Іван пише тобі: «Мы приедем завтра вечером».", "Іван написав тобі сьогодні вранці. Привет, встречаемся завтра в десять, не опаздывай."]) {
      const t = await held({}, MIXED);
      await exchange(t, { text: "Прочитай последнее письмо от Ивана", lang: "ru" }, reply);
      expect(t.session.spokenLang).toBe("uk");
    }
  });

  test("auto: asked in one script to go on in another, the conversation is there with the next phrase", async () => {
    const t = await held({}, MIXED);
    await exchange(t, { text: "Давай говорити англійською", lang: "uk" }, "Sure, let's speak English.");
    await exchange(t, { text: "What is the plan for today", lang: "en" }, "One meeting at three.");
    expect(t.session.spokenLang).toBe("en");
  });

  test("a fixed reply language: the hearing follows the person, not an older conversation", async () => {
    const t = await held({ reply_lang: "uk" }, ["Sure, English it is.", "One meeting at three."]);
    await exchange(t, { text: "Привіт, як у тебе справи?", lang: "uk" }, "Добре.");
    await exchange(t, { text: "Що в мене сьогодні?", lang: "uk" }, "Нічого.");
    expect(t.worker.sttPriors.at(-1)).toBe("uk");
  });

  test("auto: a Ukrainian conversation heard by an STT that names no language never gets the Russian voice", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "так, я тут", lang: "" }, "Збережено.")).toEqual(["uk"]);
    expect(await exchange(t, { text: "стоп", lang: "" }, "Скасовано. Рахунок сплачено.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "окей", lang: "" }, "Перевір пошту. Мені треба подумати.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "ок", lang: "" }, "Ок. Записав.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "що там", lang: "" }, "Файл. Один.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "ок, так", lang: "" }, "Так, ок. Записав.")).toEqual(["uk", "uk"]);
    expect(t.session.spokenLang).toBe("uk");
  });

  test("auto: ru → uk: a letter Russian does not have switches the voice at once", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привет, давай поговорим по-русски", lang: "" }, "Хорошо, говорю по-русски.");
    expect(t.session.spokenLang).toBe("ru");
    expect(await exchange(t, { text: "Ні, не треба", lang: "" }, "Я тут і чую тебе. Подзвонити мамі?")).toEqual(["uk", "uk"]);
    expect(t.session.spokenLang).toBe("uk");
  });

  test("auto: a reply that changes language is voiced sentence by sentence", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "hello", lang: "en" }, "Sure. Ось переклад українською.")).toEqual(["en", "uk"]);
    expect(t.out.filter((m) => m.type === "speak_started").length).toBe(1);
  });

  test("auto: an opening that could be either language is voiced in the language of the rest of the reply", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привіт, як справи?", lang: "uk" }, "Привіт! Усе добре.");
    expect(await exchange(t, { text: "Джень добрый.", lang: "ru" }, "Добрий день! Чим можу допомогти?")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "А теперь по-русски, ещё раз", lang: "ru" }, "Готово. Это всё, что ты просил.")).toEqual(["ru", "ru"]);
  });

  test("auto: words in another script do not switch the voice or the user's language", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    const reply = "Готово. Открыл pull request в GitHub. Что дальше?";
    expect(await exchange(t, { text: "Сделай это", lang: "ru" }, reply)).toEqual(["ru", "ru", "ru"]);
    expect(await exchange(t, { text: "Давай дальше", lang: "ru" }, "Done. Что дальше?")).toEqual(["en", "ru"]);
    expect(t.session.spokenLang).toBe("ru");
    expect(t.worker.sttPriors.at(-1)).toBe("ru");
  });

  test("auto: after an English turn, a Ukrainian reply with English words gets the Ukrainian voice throughout", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Now in English", lang: "en" }, "Okay.")).toEqual(["en"]);
    const reply = "Зробив commit і відкрив pull request. Готово. Що далі з GitHub?";
    expect(await exchange(t, { text: "do it", lang: "en" }, reply)).toEqual(["uk", "uk", "uk"]);
    expect(await exchange(t, { text: "Answer in Ukrainian please", lang: "en" }, "Добре, ось статус GitHub. Усе працює.")).toEqual(["uk", "uk"]);
  });

  test("auto: a sentence that reads as a language not in the table keeps the voice of the conversation", async () => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, tts: { ...DEFAULT_VOICE_SETTINGS.tts, en: "pokka", uk: "pokka" }, added: ["uk", "en"] });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Привіт, як справи?", lang: "uk" }, "Все работает хорошо, это уже готово.")).toEqual(["ru"]);
    expect(t.worker.ttsVoices).toEqual(["uk"]);
  });

  test("auto: a sentence of numbers alone is said in the language of the reply around it", async () => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, added: ["en", "uk", "de"] });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "Порахуй до десяти", lang: "uk" }, "1, 2, 3, 4, 5. Готово, це все.")).toEqual(["uk", "uk"]);
    expect(await exchange(t, { text: "Порахуй німецькою", lang: "uk" }, "Natürlich, ich zähle jetzt. 1, 2, 3, 4, 5.")).toEqual(["de", "de"]);
  });

  test("auto: an announcement (not an answer to the user) never changes the user's language", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привіт", lang: "uk" }, "Привіт!");
    expect(t.session.announce("Это всё, задача готова.")).toEqual({ spoken: true });
    await t.flush();
    expect(t.worker.ttsLangs.at(-1)).toBe("ru");
    expect(t.session.spokenLang).toBe("uk");
  });

  test("a fixed reply language keeps its voice whatever is heard or written", async () => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, replyLang: "uk" });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(await exchange(t, { text: "hello", lang: "en" }, "Sure. Here you go.")).toEqual(["uk", "uk"]);
  });

  test("auto: STT is nudged by the conversation's current language, not the first one heard", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    await exchange(t, { text: "Привіт", lang: "uk" }, "Привіт!");
    await exchange(t, { text: "Now in English", lang: "en" }, "Okay.");
    await exchange(t, { text: "And again", lang: "en" }, "Yes.");
    expect(t.worker.sttPriors.at(0)).toBe("");
    expect(t.worker.sttPriors.at(-1)).toBe("en");
  });
});

describe("VoiceHub — default-off flag", () => {
  test("voice is off unless AGENTIC_VOICE=1", () => {
    expect(voiceHubOptionsFromEnv({}).enabled).toBe(false);
    expect(voiceHubOptionsFromEnv({ AGENTIC_VOICE: "true" }).enabled).toBe(false);
    expect(voiceHubOptionsFromEnv({ AGENTIC_VOICE: "1" }).enabled).toBe(true);
  });

  test("a disabled hub answers voice_start with voice_disabled and never builds a worker", () => {
    let built = 0;
    const hub = new VoiceHub({ enabled: false, createWorker: () => (built++, new FakeWorker()), idleMs: 0 });
    try {
      const sent: ServerMessage[] = [];
      const ws = {
        data: {},
        send: (d: string | Uint8Array) => {
          if (typeof d === "string") sent.push(JSON.parse(d) as ServerMessage);
          return 1;
        },
      };
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      expect(built).toBe(0);
      expect(sent.some((m) => m.type === "voice_error" && m.code === "voice_disabled" && m.message.includes("Settings → Voice and language"))).toBe(true);
      expect(sent.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "voice_disabled" });
      hub.close(ws);
    } finally {
      hub.stop();
    }
  });
});

describe("VoiceHub — Settings turns voice on and off live", () => {
  test("setEnabled(true) lets the next voice_start build the worker; setEnabled(false) refuses again", () => {
    let built = 0;
    const hub = new VoiceHub({ enabled: false, createWorker: () => (built++, new FakeWorker()), idleMs: 0 });
    try {
      const sent: ServerMessage[] = [];
      const sock = () => ({
        data: {},
        send: (d: string | Uint8Array) => {
          if (typeof d === "string") sent.push(JSON.parse(d) as ServerMessage);
          return 1;
        },
      });
      const start = JSON.stringify({ type: "voice_start", reply_lang: "en" });
      hub.setEnabled(true);
      expect(hub.enabled).toBe(true);
      const a = sock();
      hub.message(a, start);
      expect(built).toBe(1);
      expect(sent.some((m) => m.type === "voice_error")).toBe(false);
      hub.close(a);

      hub.setEnabled(false);
      sent.length = 0;
      const b = sock();
      hub.message(b, start);
      expect(built).toBe(1);
      expect(sent.some((m) => m.type === "voice_error" && m.code === "voice_disabled")).toBe(true);
      hub.close(b);
    } finally {
      hub.stop();
    }
  });
});

describe("VoiceHub — a brain never waits forever for its turn", () => {
  test("the mic falls silent just after the user went on: the turn stays undecided, and its brain may act after the longest wait", async () => {
    const hub = new VoiceHub({ createWorker: () => new FakeWorker() });
    try {
      const sent: ServerMessage[] = [];
      const ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" && sent.push(JSON.parse(d) as ServerMessage), 1) };
      const seen = async (ok: (m: ServerMessage) => boolean) => {
        for (let i = 0; i < 2000 && !sent.some(ok); i++) await Promise.resolve();
        return sent.find(ok);
      };
      const mic = (amp: number, frames: number) => hub.message(ws, new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      await seen((m) => m.type === "voice_state" && m.state === "listening");
      mic(9000, 16);
      mic(0, 10);
      const turn = await seen((m) => m.type === "user_turn");
      if (turn?.type !== "user_turn") throw new Error("no spoken turn");
      hub.message(ws, JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "c1" }));
      sent.length = 0;
      mic(9000, 3);
      expect(await seen((m) => m.type === "voice_state" && m.state === "hearing")).toBeDefined();

      jest.useFakeTimers();
      let mayAct: boolean | undefined;
      void hub.turnKept("c1").then((k) => (mayAct = k));
      const settle = async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve();
      };
      jest.advanceTimersByTime(FATE_WAIT_MAX_MS - 1);
      await settle();
      expect(mayAct).toBeUndefined();
      jest.advanceTimersByTime(1);
      await settle();
      expect(mayAct).toBe(true);
    } finally {
      hub.stop();
      jest.useRealTimers();
    }
  });
});

describe("VoiceHub — one VAD stream per worker", () => {
  test("a second session replaces the first: the first ends with an error, and its close does not reset the new session's VAD", async () => {
    const worker = new FakeWorker();
    const hub = new VoiceHub({ createWorker: () => worker, idleMs: 0 });
    try {
      const sent: { a: ServerMessage[]; b: ServerMessage[] } = { a: [], b: [] };
      const sock = (k: "a" | "b") => ({
        data: {},
        send: (d: string | Uint8Array) => {
          if (typeof d === "string") sent[k].push(JSON.parse(d) as ServerMessage);
          return 1;
        },
      });
      const a = sock("a");
      const b = sock("b");
      const start = JSON.stringify({ type: "voice_start", reply_lang: "en" });
      const listening = (k: "a" | "b") =>
        sent[k].some((m) => m.type === "voice_state" && m.state === "listening");
      hub.message(a, start);
      const deadline = Date.now() + 2000;
      while (!listening("a") && Date.now() < deadline) await Promise.resolve();
      expect(listening("a")).toBe(true);

      hub.message(b, start);
      while (!listening("b") && Date.now() < deadline) await Promise.resolve();
      expect(listening("b")).toBe(true);
      expect(sent.a.some((m) => m.type === "voice_error" && m.code === "replaced")).toBe(true);
      expect(sent.a.at(-1)).toEqual({ type: "voice_state", state: "error", detail: "replaced" });

      const resets = worker.vadResets;
      hub.close(a);
      expect(worker.vadResets).toBe(resets);
      hub.close(b);
      expect(worker.vadResets).toBe(resets + 1);
    } finally {
      hub.stop();
    }
  });
});

describe("VoiceSession — speaking the reply while it streams (turn_link)", () => {
  async function turnReady(replies: ReplyTap) {
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, replies);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn") as { turn_id: string } | undefined;
    expect(turn).toBeDefined();
    return { ...t, id: turn!.turn_id };
  }
  const tick = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  test("the first sentence is spoken while the rest of the reply is still being written", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "c1" }));
    tap.publish("c1", { type: "delta", text: "Hello there. Sec" });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Hello there."]);
    expect(t.out).toContainEqual({ type: "speak_started", turn_id: t.id, lang: "en" });
    tap.publish("c1", { type: "delta", text: "ond one" });
    tap.publish("c1", { type: "round_end", toolUse: false });
    tap.publish("c1", { type: "done" });
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Hello there.", "Second one"]);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "Hello there. Second one" }));
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Hello there.", "Second one"]);
    expect(t.out.at(-1)).toEqual({ type: "speak_done", turn_id: t.id });
    expect(tap.size).toBe(0);
  });

  async function openedInUkrainian(tap: ReplyTap, added: SpokenLang[] = ["en", "uk"]) {
    const t = await openedInRussian(tap, added, { text: "Привіт, що в мене сьогодні за плани?", lang: "uk" });
    const say = async (...texts: string[]) => {
      for (const text of texts) {
        tap.publish("o1", { type: "delta", text });
        await tick();
      }
    };
    const finish = async (text: string) => {
      tap.publish("o1", { type: "round_end", toolUse: false });
      tap.publish("o1", { type: "done" });
      t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text }));
      for (let i = 0; i < 4; i++) {
        t.worker.finishTts();
        await tick();
      }
      expect(t.out.at(-1)).toEqual({ type: "speak_done", turn_id: t.id });
    };
    return { ...t, say, finish };
  }

  test("a long first sentence is heard from its first part while the rest is written; both parts have one voice and nothing is said twice", async () => {
    const t = await openedInUkrainian(new ReplyTap());
    const [opening, rest] = ["Завтра у Львові буде сонячно й тепло,", "open air concert, Visual Studio Code meetup."];
    await t.say(`${opening} `);
    expect(t.worker.ttsTexts).toEqual([opening]);
    await t.say(rest);
    await t.finish(`${opening} ${rest}`);
    expect(t.worker.ttsTexts).toEqual([opening, rest]);
    expect(t.worker.ttsLangs).toEqual(["uk", "uk"]);
  });

  test("the rest of a started sentence that only the final text brings keeps its voice", async () => {
    const t = await openedInUkrainian(new ReplyTap());
    await t.say("Завтра у Львові буде сонячно й тепло, o");
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "Завтра у Львові буде сонячно й тепло, open air concert." }));
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Завтра у Львові буде сонячно й тепло,", "open air concert."]);
    expect(t.worker.ttsLangs).toEqual(["uk", "uk"]);
  });

  test("a sentence that opens with foreign names waits, and is read in the language of the conversation", async () => {
    const t = await openedInUkrainian(new ReplyTap());
    const text = "Visual Studio Code, Docker Desktop, GitHub Copilot — це програми, які ти відкривав сьогодні.";
    await t.say(...text.split(/(?<= )/));
    expect(t.worker.ttsTexts).toEqual([]);
    await t.finish(text);
    expect(t.worker.ttsTexts).toEqual([text]);
    expect(t.worker.ttsLangs).toEqual(["uk"]);
  });

  test("a sentence whose first part fits two languages waits, and is read in the one it is written in", async () => {
    const t = await openedInUkrainian(new ReplyTap(), ["en", "uk", "ru"]);
    const text = "Хорошо, завтра утром в городе тепло, но вечером мы ждём дождь.";
    await t.say(...text.split(/(?<= )/));
    await t.finish(text);
    expect(new Set(t.worker.ttsLangs)).toEqual(new Set(["ru"]));
  });

  test("a sentence started in a dropped round does not lend its voice to the next one", async () => {
    const tap = new ReplyTap();
    const t = await openedInUkrainian(tap);
    await t.say("Добре, я запамʼятаю, що ти любиш зелений чай, і ");
    expect(t.worker.ttsTexts).toHaveLength(1);
    tap.publish("o1", { type: "round_end", toolUse: true, tools: ["memory_remember"] });
    await t.say("The meeting is moved to Friday at noon.");
    await t.finish("The meeting is moved to Friday at noon.");
    expect(t.worker.ttsLangs).toEqual(["uk", "en"]);
  });

  test("a speed chosen in the middle of a reply is heard from its next sentence, without another load", async () => {
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, speed: "slow" };
    const t = setup(undefined, settings);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    expect(t.session.announce("First sentence. Second sentence.")).toEqual({ spoken: true });
    settings.speed = "fast";
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["First sentence.", "Second sentence."]);
    expect(t.worker.ttsSpeeds).toEqual(["slow", "fast"]);
    expect(t.worker.loads).toHaveLength(1);
    t.worker.finishTts();
  });

  async function openedInRussian(tap: ReplyTap, added: SpokenLang[] = ["en", "pl", "uk"], heard: { text: string; lang: SpokenLang } = { text: "Джень добрый.", lang: "ru" }) {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, added }, tap);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await t.flush();
    t.worker.heard = heard;
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const id = (t.out.find((m) => m.type === "user_turn") as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "o1" }));
    return { ...t, id };
  }

  test("an opening that could be either language waits for the next words, and no longer than they need", async () => {
    const tap = new ReplyTap();
    const t = await openedInRussian(tap);
    tap.publish("o1", { type: "delta", text: "Добрий день! Чим мож" });
    await tick();
    expect(t.worker.ttsTexts).toEqual([]);
    tap.publish("o1", { type: "delta", text: "у допомогти сьогодні з Краковом" });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Добрий день!"]);
    tap.publish("o1", { type: "delta", text: "?" });
    tap.publish("o1", { type: "round_end", toolUse: false });
    tap.publish("o1", { type: "done" });
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsLangs).toEqual(["uk", "uk"]);
  });

  test("an opening is not held once the next words are clearly in a language it cannot be", async () => {
    const tap = new ReplyTap();
    const t = await openedInRussian(tap);
    tap.publish("o1", { type: "delta", text: "Готово. Claude Code finished the refactor and " });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Готово."]);
  });

  for (const name of ["GitHub", "Claude Code", "Visual Studio Code"]) {
    test(`a name in another script does not decide the opening's voice: ${name}`, async () => {
      const tap = new ReplyTap();
      const t = await openedInRussian(tap, ["en", "uk"]);
      for (const word of `Готово. ${name} завершив рефакторинг і всі тести пройшли.`.split(" ")) {
        tap.publish("o1", { type: "delta", text: `${word} ` });
        await tick();
      }
      tap.publish("o1", { type: "round_end", toolUse: false });
      tap.publish("o1", { type: "done" });
      t.worker.finishTts();
      await tick();
      expect(t.worker.ttsLangs).toEqual(["uk", "uk"]);
    });
  }

  test("an opening that nothing explains is spoken when its round ends", async () => {
    const tap = new ReplyTap();
    const t = await openedInRussian(tap);
    tap.publish("o1", { type: "delta", text: "Добре. Го" });
    await tick();
    expect(t.worker.ttsTexts).toEqual([]);
    tap.publish("o1", { type: "round_end", toolUse: true, tools: ["web_search"] });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Добре."]);
  });

  test("an opening still held when the final text comes is spoken once", async () => {
    const tap = new ReplyTap();
    const t = await openedInRussian(tap);
    tap.publish("o1", { type: "delta", text: "Добре. Го" });
    tap.publish("o1", { type: "done" });
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "Добре. Готово." }));
    await tick();
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Добре.", "Готово."]);
  });

  test("a round that only writes memory is not spoken: one confirmation, after the write (live test 2026-12-14)", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "m1" }));
    tap.publish("m1", { type: "delta", text: "I'll remember that." });
    tap.publish("m1", { type: "round_end", toolUse: true, tools: ["memory_remember"] });
    await tick();
    expect(t.worker.ttsTexts).toEqual([]);
    tap.publish("m1", { type: "delta", text: "Noted." });
    tap.publish("m1", { type: "round_end", toolUse: false });
    tap.publish("m1", { type: "done" });
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "Noted." }));
    await tick();
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Noted."]);
    expect(t.out.at(-1)).toEqual({ type: "speak_done", turn_id: t.id });
  });

  test("a save the person did not ask for is neither spoken nor shown as remembering", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "m1" }));
    tap.publish("m1", { type: "delta", text: "I'll remember that." });
    tap.publish("m1", { type: "round_end", toolUse: true, tools: [], unsaved: true });
    tap.publish("m1", { type: "delta", text: "Nice name." });
    tap.publish("m1", { type: "round_end", toolUse: false });
    tap.publish("m1", { type: "done" });
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "Nice name." }));
    await tick();
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Nice name."]);
    expect(t.out.filter((m) => m.type === "activity")).toEqual([]);
  });

  test("text from before the link is replayed; a tool round's preamble is said once, then the answer", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    tap.publish("c2", { type: "delta", text: "Let me check." });
    tap.publish("c2", { type: "round_end", toolUse: true });
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "c2" }));
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Let me check."]);
    tap.publish("c2", { type: "delta", text: "It is sunny." });
    tap.publish("c2", { type: "round_end", toolUse: false });
    tap.publish("c2", { type: "done" });
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "It is **sunny**." }));
    t.worker.finishTts();
    await tick();
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Let me check.", "It is sunny."]);
    expect(t.out.filter((m) => m.type === "speak_started")).toHaveLength(1);
    expect(t.out.at(-1)).toEqual({ type: "speak_done", turn_id: t.id });
  });

  test("the final speak skips sentences the stream said even when punctuation or markup differ", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "c5" }));
    tap.publish("c5", { type: "delta", text: "Hello there. Bye" });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Hello there."]);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "Hello *there*! Bye now." }));
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["Hello there.", "Bye now."]);
  });

  test("playback stopped by the overlay ends the link: later streamed text says nothing", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "c6" }));
    tap.publish("c6", { type: "delta", text: "One. Two" });
    await tick();
    t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
    await tick();
    tap.publish("c6", { type: "delta", text: " more. Three. " });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["One."]);
  });

  test("a link for a turn that may not speak (unknown id) says nothing", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: "nope", client_session_id: "c3" }));
    tap.publish("c3", { type: "delta", text: "One. Two. " });
    await tick();
    expect(t.worker.ttsTexts).toEqual([]);
    expect(tap.size).toBe(0);
  });

  test("barge-in stops the streamed reply and later text for it is dropped", async () => {
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "c4" }));
    tap.publish("c4", { type: "delta", text: "One. Two" });
    await tick();
    t.worker.chunk(24000 * 5);
    t.mic(9000, 16);
    await t.flush();
    expect(t.out).toContainEqual({ type: "barge_in" });
    tap.publish("c4", { type: "delta", text: ". Three. " });
    await tick();
    expect(t.worker.ttsTexts).toEqual(["One."]);
  });

  test("without a link the whole reply is spoken after speak, as before", async () => {
    const t = await turnReady(new ReplyTap());
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "A. B." }));
    await tick();
    t.worker.finishTts();
    await tick();
    expect(t.worker.ttsTexts).toEqual(["A.", "B."]);
  });

  test("a long reply is spoken to its end, streamed and from the final speak (no 3-sentence cap)", async () => {
    const say = async (t: { worker: { finishTts: () => void } }, n: number) => {
      for (let i = 0; i < n; i++) {
        t.worker.finishTts();
        await tick();
      }
    };
    const tap = new ReplyTap();
    const t = await turnReady(tap);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: t.id, client_session_id: "c7" }));
    tap.publish("c7", { type: "delta", text: "One. Two. Three. Four. Five" });
    await tick();
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: t.id, text: "One. Two. Three. Four. Five. Six. One." }));
    await say(t, 8);
    expect(t.worker.ttsTexts).toEqual(["One.", "Two.", "Three.", "Four.", "Five.", "Six.", "One."]);

    const plain = await turnReady(new ReplyTap());
    plain.session.handleText(JSON.stringify({ type: "speak", turn_id: plain.id, text: "A. B. C. D. E." }));
    await say(plain, 6);
    expect(plain.worker.ttsTexts).toEqual(["A.", "B.", "C.", "D.", "E."]);
  });
});

describe("VoiceHub — prewarm", () => {
  test("the voice loaded ahead is the one Engine will speak with: the fixed reply language, else the last language heard, else the one of the conversation", async () => {
    const worker = new FakeWorker();
    const warmed: string[] = [];
    worker.warm = (lang) => warmed.push(lang);
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, added: ["uk", "en"] };
    let words: string | undefined;
    const hub = new VoiceHub({ createWorker: () => worker, settings: () => settings, lastWords: () => words });
    const waitUntil = async (ok: () => boolean): Promise<void> => {
      for (const end = Date.now() + 4_000; !ok() && Date.now() < end; ) await new Promise<void>((r) => setImmediate(r));
      expect(ok()).toBe(true);
    };
    const first = async (): Promise<unknown> => {
      await hub.prewarm();
      return worker.loads.at(-1)!.speakFirst;
    };
    try {
      expect(await first()).toEqual(["uk"]);
      words = "What is the weather like tomorrow?";
      expect(await first()).toEqual(["en"]);
      const ws = { data: {}, send: () => 0 };
      hub.opened(ws);
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
      await waitUntil(() => hub.canSpeak);
      expect(worker.loads.at(-1)!.speakFirst).toEqual(["en"]);
      worker.heard = { text: "Яка завтра погода?", lang: "uk" };
      const mic = (amp: number, frames: number) => hub.message(ws, new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
      mic(9000, 20);
      mic(0, 40);
      await waitUntil(() => warmed.length > 0);
      expect(warmed).toEqual(["uk"]);
      expect(await first()).toEqual(["uk"]);
      settings.replyLang = "pl";
      expect(await first()).toEqual(["pl"]);
      settings.tts = { ...settings.tts, en: "pokka", pl: "macos-say" };
      expect(await first()).toEqual(["en"]);
      const again = { data: {}, send: () => 0 };
      hub.opened(again);
      const before = worker.loads.length;
      hub.message(again, JSON.stringify({ type: "voice_start", reply_lang: "pl" }));
      await waitUntil(() => worker.loads.length > before);
      expect(worker.loads.at(-1)!.speakFirst).toEqual(["en"]);
    } finally {
      hub.stop();
    }
  });

  test("loads the chosen models at start and then idles out", async () => {
    const worker = new FakeWorker();
    let built = 0;
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, stt: "parakeet-tdt-0.6b-v3", speakers: { pokka: "pl" } };
    const hub = new VoiceHub({ createWorker: () => (built++, worker), idleMs: 0, settings: () => settings });
    try {
      await hub.prewarm();
      expect(built).toBe(1);
      expect(worker.loads).toEqual([{ stt: "parakeet-tdt-0.6b-v3", tts: settings.tts, speakers: { pokka: "pl" }, speakFirst: ["en"] }]);
      expect(hub.stats().workerPid).toBeUndefined();
    } finally {
      hub.stop();
    }
  });

  test("a conversation asks for the same voices as the load before it", async () => {
    const worker = new FakeWorker();
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, added: ["en"], speakers: { pokka: "pl" } };
    const hub = new VoiceHub({ createWorker: () => worker, settings: () => settings });
    try {
      await hub.prewarm();
      hub.message({ data: {}, send: () => 1 }, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      expect(worker.loads).toHaveLength(2);
      expect(worker.loads[1]).toEqual(worker.loads[0]!);
    } finally {
      hub.stop();
    }
  });

  test("with no idle delay set the worker stays loaded: after prewarm, and after the last voice session closes", async () => {
    const worker = new FakeWorker();
    let built = 0;
    const hub = new VoiceHub({ createWorker: () => (built++, worker) });
    try {
      await hub.prewarm();
      expect(hub.stats()).toEqual({ sessions: 0, workerPid: 1, idleTimer: false });
      const ws = { data: {}, send: () => 1 };
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      hub.close(ws);
      expect(hub.stats()).toEqual({ sessions: 0, workerPid: 1, idleTimer: false });
      expect(built).toBe(1);
    } finally {
      hub.stop();
    }
  });

  test("turning voice off lets the loaded worker go at once, and ends a session that is talking: its socket closes, nothing is sent", async () => {
    const hub = new VoiceHub({ createWorker: () => new FakeWorker() });
    try {
      await hub.prewarm();
      hub.setEnabled(false);
      expect(hub.stats().workerPid).toBeUndefined();

      hub.setEnabled(true);
      const sent: string[] = [];
      const closes: (number | undefined)[] = [];
      const ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" && sent.push(d), 1), close: (code?: number) => void closes.push(code) };
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      for (let i = 0; i < 20 && !sent.some((d) => d.includes('"listening"')); i++) await Promise.resolve();
      expect(sent.some((d) => d.includes('"listening"'))).toBe(true);
      const before = sent.length;
      hub.setEnabled(false);
      expect(hub.stats()).toStrictEqual({ sessions: 0, workerPid: undefined, idleTimer: false });
      expect(closes).toEqual([VOICE_OFF_CLOSE_CODE]);
      expect(sent.slice(before)).toEqual([]);
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      expect(sent.slice(before)).toEqual([]);
      hub.close(ws);
      expect(hub.stats().sessions).toBe(0);
    } finally {
      hub.stop();
    }
  });

  test("a socket that opens after voice was switched off is closed at once", () => {
    const hub = new VoiceHub({ enabled: false, createWorker: () => new FakeWorker() });
    try {
      const closes: (number | undefined)[] = [];
      const ws = { data: {}, send: () => 1, close: (code?: number) => void closes.push(code) };
      hub.opened(ws);
      expect(closes).toEqual([VOICE_OFF_CLOSE_CODE]);
      expect(hub.stats().sessions).toBe(0);
    } finally {
      hub.stop();
    }
  });

  test("a disabled hub does not spawn anything", async () => {
    let built = 0;
    const hub = new VoiceHub({ enabled: false, createWorker: () => (built++, new FakeWorker()) });
    try {
      await hub.prewarm();
      expect(built).toBe(0);
    } finally {
      hub.stop();
    }
  });

  test("a worker that cannot start (uv not installed) is logged, never thrown: turning voice on must not crash the daemon", async () => {
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const hub = new VoiceHub({
      createWorker: () => {
        throw new VoiceWorkerError("worker_unavailable", "voice worker cannot start: install uv: brew install uv");
      },
    });
    try {
      await hub.prewarm();
      expect(lines).toEqual(["[voice] prewarm failed: voice worker cannot start: install uv: brew install uv"]);
      expect(hub.stats().workerPid).toBeUndefined();
    } finally {
      spy.mockRestore();
      hub.stop();
    }
  });

  test("prewarm is on by default and off with AGENTIC_VOICE_PREWARM=0", () => {
    expect(voiceHubOptionsFromEnv({ AGENTIC_VOICE: "1" }).prewarm).toBe(true);
    expect(voiceHubOptionsFromEnv({ AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0" }).prewarm).toBe(false);
  });
});

describe("VoiceSession — captions for the voice pill", () => {
  const tick = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  async function started(opts: { interim?: boolean; replies?: ReplyTap } = {}) {
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, opts.replies, opts.interim !== undefined ? { interim: opts.interim } : {});
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    return t;
  }

  test("interim on: the user's words so far arrive as user_partial while they talk, before user_turn", async () => {
    const t = await started({ interim: true });
    t.worker.heard = { text: "hello there Engine", lang: "en" };
    t.mic(9000, 40);
    await t.flush();
    expect(t.out).toContainEqual({ type: "user_partial", text: "hello there", draft_chars: "hello there".length });
    expect(t.out.some((m) => m.type === "user_turn")).toBe(false);
    t.mic(0, 10);
    await t.flush();
    expect(t.log.indexOf("user_partial")).toBeLessThan(t.log.indexOf("user_turn"));
  });

  test("interim off (the session default): only the pause gives a partial", async () => {
    const t = await started();
    t.mic(9000, 40);
    await t.flush();
    expect(t.out.some((m) => m.type === "user_partial")).toBe(false);
  });

  test("muted: no partials go out", async () => {
    const t = await started({ interim: true });
    t.mic(9000, 20);
    t.session.handleText(JSON.stringify({ type: "mute", muted: true }));
    await t.flush();
    expect(t.out.some((m) => m.type === "user_partial")).toBe(false);
  });

  test("each sentence's speak_text goes out right before its first audio frame", async () => {
    const t = await started();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const id = (t.out.find((m) => m.type === "user_turn") as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "First one. Second one." }));
    await tick();
    t.worker.chunk(24_000);
    t.worker.finishTts();
    await tick();
    t.worker.chunk(12_000);
    t.worker.finishTts();
    await tick();
    const texts = t.out.filter((m) => m.type === "speak_text");
    expect(texts).toEqual([
      { type: "speak_text", turn_id: id, text: "First one." },
      { type: "speak_text", turn_id: id, text: "Second one." },
    ]);
    const reply = t.log.slice(t.log.indexOf("speak_started"));
    expect(reply.slice(0, 2)).toEqual(["speak_started", "speak_text"]);
    expect(reply[2]).toBe("audio");
    const second = reply.lastIndexOf("speak_text");
    expect(reply[second + 1]).toBe("audio");
    expect(reply.slice(1, second).every((x) => x === "speak_text" || x === "audio")).toBe(true);
  });

  test("a tool round while thinking sends activity with a short label; names only", async () => {
    const tap = new ReplyTap();
    const t = await started({ replies: tap });
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const id = (t.out.find((m) => m.type === "user_turn") as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "cap1" }));
    tap.publish("cap1", { type: "round_end", toolUse: true, tools: ["notion__search_pages"] });
    await tick();
    expect(t.out).toContainEqual({ type: "activity", turn_id: id, label: "Using Notion…" });
    tap.publish("cap1", { type: "round_end", toolUse: true, tools: ["memory_search"] });
    await tick();
    expect(t.out).toContainEqual({ type: "activity", turn_id: id, label: "Searching memory…" });
  });

  test("a retracted turn's reply link is dropped: a later tool round sends no activity", async () => {
    const tap = new ReplyTap();
    const t = await started({ replies: tap });
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const id = (t.out.find((m) => m.type === "user_turn") as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "cap2" }));
    t.mic(9000, 16);
    await t.flush();
    expect(t.out).toContainEqual({ type: "turn_retracted", turn_id: id });
    tap.publish("cap2", { type: "round_end", toolUse: true, tools: ["memory_search"] });
    await tick();
    expect(t.out.some((m) => m.type === "activity")).toBe(false);
  });
});

describe("VoiceSession: speak-first text is voiced in its own language", () => {
  test("langFromText: an English line in a Ukrainian conversation gets the English voice; without it, the reply language", async () => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, replyLang: "uk" });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "uk" }));
    await t.flush();
    expect(t.session.announce("1 draft is ready.", { polite: true, langFromText: true })).toEqual({ spoken: true });
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    expect(t.out.filter((m) => m.type === "speak_started").map((m) => (m as { lang: string }).lang)).toEqual(["en"]);
    expect(t.session.announce("Claude finished.")).toEqual({ spoken: true });
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    expect(t.out.filter((m) => m.type === "speak_started").map((m) => (m as { lang: string }).lang)).toEqual(["en", "uk"]);
  });

  test.each([["the app stopped the playback", "playback_stopped"], ["the conversation was closed", "voice_stop"]])("a line cut while it still plays is reported: %s", async (_, type) => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    let cuts = 0;
    const heard: (number | undefined)[] = [];
    t.session.announce("Bear is cheaper.", { polite: true, onHeard: (at) => heard.push(at), onCut: () => { cuts += 1; } });
    await t.flush();
    t.worker.chunk(24000 * 3);
    t.worker.finishTts();
    await t.flush();
    expect(heard).toEqual([expect.any(Number)]);
    expect(cuts).toBe(0);
    t.session.handleText(JSON.stringify({ type }));
    t.session.handleText(JSON.stringify({ type }));
    expect(cuts).toBe(1);
  });

  test("a Claude Code line arriving during a speak-first line cuts it and is read in the conversation's voice", async () => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, replyLang: "uk" });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "uk" }));
    await t.flush();
    const heard: (number | undefined)[] = [];
    t.session.announce("Call Bob.", { polite: true, langFromText: true, onHeard: (at) => heard.push(at) });
    await t.flush();
    expect(t.session.announce("Готово, зміни закомічені.")).toEqual({ spoken: true });
    await t.flush();
    expect(heard).toStrictEqual([undefined]);
    t.worker.finishTts();
    await t.flush();
    expect(t.worker.ttsTexts).toEqual(["Call Bob.", "Готово, зміни закомічені."]);
    expect(t.worker.ttsLangs).toEqual(["en", "uk"]);
  });

  test("same script as the conversation: the conversation's voice (a Russian line in a Russian session)", async () => {
    const t = setup(undefined, { ...DEFAULT_VOICE_SETTINGS, replyLang: "ru" });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "ru" }));
    await t.flush();
    t.session.announce("Пора спать.", { polite: true, langFromText: true });
    await t.flush();
    expect(t.out.filter((m) => m.type === "speak_started").map((m) => (m as { lang: string }).lang)).toEqual(["ru"]);
  });
});

describe("VoiceSession: Claude Code bridge (spec claude-code-voice-bridge)", () => {
  test("announce: refused when voice is off; queued after an earlier announcement; barge-in cuts it", async () => {
    const t = setup();
    expect(t.session.announce("Hello.")).toEqual({ spoken: false, reason: "Engine voice is not on (no open voice session)" });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    expect(t.session.announce("**")).toEqual({ spoken: false, reason: "nothing speakable in the text" });

    expect(t.session.announce("First one. Second one.")).toEqual({ spoken: true });
    expect(t.session.announce("Third one.")).toEqual({ spoken: true });
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    expect(t.worker.ttsTexts).toEqual(["First one.", "Second one.", "Third one."]);
    const started = t.out.filter((m) => m.type === "speak_started");
    expect(started).toEqual([{ type: "speak_started", turn_id: "cc-1", lang: "en" }]);
    expect(t.out.some((m) => m.type === "speak_done" && m.turn_id === "cc-1")).toBe(true);

    t.session.announce("Fourth.");
    await t.flush();
    t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
    await t.flush();
    expect(t.worker.ttsCancelled).toBe(1);
  });

  test("announce exclusive + onHeard: cut → reported, and speech started from the callback stays current (cuttable)", async () => {
    const t = setup();
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.session.announce("Narration first.");
    const events: string[] = [];
    const ask = (n: number): void => {
      t.session.announce(`Question ${n}.`, { exclusive: true, onHeard: (at) => (events.push(`${n}:${at === undefined ? "cut" : "heard"}`), at === undefined && n < 2 ? ask(n + 1) : undefined) });
    };
    ask(1);
    await t.flush();
    expect(t.worker.ttsCancelled).toBe(1);
    t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
    await t.flush();
    expect(events).toEqual(["1:cut"]);
    t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
    await t.flush();
    expect(events).toEqual(["1:cut", "2:cut"]);

    t.session.announce("A question.", { exclusive: true });
    expect(t.session.announce("Narration.")).toEqual({ spoken: false, reason: "Engine is asking the user a question" });
    t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
    await t.flush();

    let heardAt: number | undefined;
    t.session.announce("Last question.", { exclusive: true, onHeard: (at) => (heardAt = at) });
    await t.flush();
    for (let i = 0; i < 8; i++) t.worker.finishTts();
    await t.flush();
    expect(t.worker.ttsTexts.at(-1)).toBe("Last question.");
    expect(heardAt).toBeNumber();
  });

  test("voice_target claude_code: the turn goes to the bridge as bridge_turn, never user_turn", async () => {
    const forwarded: string[] = [];
    let connected = true;
    const worker = new FakeWorker();
    const out: ServerMessage[] = [];
    const session = new VoiceSession({
      send: (m) => out.push(m),
      sendAudio: () => undefined,
      acquireWorker: () => worker,
      settings: () => DEFAULT_VOICE_SETTINGS,
      bridge: {
        get connected() {
          return connected;
        },
        forward: (text) => (connected ? (forwarded.push(text), true) : false),
      },
    });
    sessions.push(session);
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await session.turnTaker?.settled();
        await Promise.resolve();
      }
    };
    const mic = (amp: number, frames: number) => session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));

    session.handleText(JSON.stringify({ type: "voice_target", target: "claude_code" }));
    expect(out.at(-1)).toEqual({ type: "bridge_status", target: "claude_code", connected: true });
    session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await flush();
    mic(9000, 20);
    mic(0, 30);
    await flush();
    expect(forwarded).toEqual(["hello"]);
    expect(out.some((m) => m.type === "bridge_turn" && m.text === "hello")).toBe(true);
    expect(out.some((m) => m.type === "user_turn")).toBe(false);

    connected = false;
    session.bridgeChanged();
    expect(out.at(-1)).toEqual({ type: "bridge_status", target: "claude_code", connected: false });
    mic(9000, 20);
    mic(0, 30);
    await flush();
    expect(out.some((m) => m.type === "voice_error" && m.code === "bridge_not_connected")).toBe(true);
  });
});

test("announce: the queue behind the sentence being spoken is capped", async () => {
  const t = setup();
  t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await t.flush();
  expect(t.session.announce("Speaking now.")).toEqual({ spoken: true });
  await t.flush();
  let accepted = 0;
  let refused: unknown;
  for (let i = 0; i < MAX_QUEUED_ANNOUNCE_SENTENCES + 2 && refused === undefined; i++) {
    const r = t.session.announce(`Line ${i}.`);
    if (r.spoken) accepted++;
    else refused = r;
  }
  expect(accepted).toBe(MAX_QUEUED_ANNOUNCE_SENTENCES);
  expect(refused).toEqual({ spoken: false, reason: "Engine is still speaking; too much queued" });
});

describe("VoiceSession: Claude Code as Engine's tool (spec engine-claude-code-tool)", () => {
  const tick = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  test("polite announce: refused while a reply is on its way or being said; said into silence", async () => {
    const tap = new ReplyTap();
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, tap);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    expect(t.session.announce("Report.", { polite: true })).toEqual({ spoken: true });
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn") as { turn_id: string };
    expect(t.session.announce("Report.", { polite: true })).toEqual({ spoken: false, reason: "busy" });
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "c" }));
    tap.publish("c", { type: "delta", text: "Sure thing." });
    await tick();
    expect(t.session.announce("Report.", { polite: true })).toEqual({ spoken: false, reason: "busy" });
    expect(t.worker.ttsCancelled).toBe(0);
  });

  test("a brain reply never cuts a permission question; the question is heard", async () => {
    const tap = new ReplyTap();
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, tap);
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    const turn = t.out.find((m) => m.type === "user_turn") as { turn_id: string };
    let heard: number | undefined | "pending" = "pending";
    t.session.announce("Claude Code wants to run the command ls. Say yes or no.", { exclusive: true, onHeard: (at) => (heard = at) });
    await t.flush();
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "c" }));
    tap.publish("c", { type: "delta", text: "Here is the answer. " });
    tap.publish("c", { type: "round_end", toolUse: false });
    tap.publish("c", { type: "done" });
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Here is the answer." }));
    await tick();
    expect(t.worker.ttsCancelled).toBe(0);
    for (let i = 0; i < 4; i++) {
      t.worker.finishTts();
      await t.flush();
    }
    expect(t.worker.ttsTexts).toEqual(["Claude Code wants to run the command ls.", "Say yes or no."]);
    expect(heard).toBeNumber();
  });

  test("while a heard question waits for its answer, Engine's reply stays quiet (its text still shows)", async () => {
    const tap = new ReplyTap();
    let waiting = true;
    const worker = new FakeWorker();
    const out: ServerMessage[] = [];
    const session = new VoiceSession({
      send: (m) => out.push(m),
      sendAudio: () => undefined,
      acquireWorker: () => worker,
      settings: () => DEFAULT_VOICE_SETTINGS,
      replies: tap,
      bridge: { connected: false, forward: () => false, consumeAnswer: () => false, questionWaiting: () => waiting },
    });
    sessions.push(session);
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await session.turnTaker?.settled();
        await Promise.resolve();
      }
    };
    const mic = (amp: number, frames: number) => session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
    session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await flush();
    mic(9000, 20);
    mic(0, 30);
    await flush();
    const turn = out.find((m) => m.type === "user_turn") as { turn_id: string };
    session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Yes, do it." }));
    await flush();
    expect(worker.ttsTexts).toEqual([]);
    expect(session.announce("Standup in five minutes.", { polite: true })).toEqual({ spoken: false, reason: "Engine is asking the user a question" });
    expect(session.announce("Report.")).toEqual({ spoken: false, reason: "Engine is asking the user a question" });
    expect(worker.ttsTexts).toEqual([]);
    expect(session.turnTaker?.state).toBe("listening");
    waiting = false;
    mic(9000, 20);
    mic(0, 30);
    await flush();
    const second = out.filter((m) => m.type === "user_turn")[1] as { turn_id: string };
    session.handleText(JSON.stringify({ type: "speak", turn_id: second.turn_id, text: "Hello." }));
    await flush();
    expect(worker.ttsTexts).toEqual(["Hello."]);
  });

  test("engine mode: a waiting question takes the spoken answer first; it is never sent as a user turn and the turn ends", async () => {
    const consumed: string[] = [];
    let waiting = true;
    const worker = new FakeWorker();
    const out: ServerMessage[] = [];
    const session = new VoiceSession({
      send: (m) => out.push(m),
      sendAudio: () => undefined,
      acquireWorker: () => worker,
      settings: () => DEFAULT_VOICE_SETTINGS,
      bridge: { connected: false, forward: () => false, consumeAnswer: (text) => (waiting ? (consumed.push(text), true) : false) },
    });
    sessions.push(session);
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await session.turnTaker?.settled();
        await Promise.resolve();
      }
    };
    const mic = (amp: number, frames: number) => session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
    session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await flush();
    mic(9000, 20);
    mic(0, 30);
    await flush();
    expect(consumed).toEqual(["hello"]);
    expect(out.some((m) => m.type === "user_turn")).toBe(false);
    expect(session.turnTaker?.state).toBe("listening");
    waiting = false;
    mic(9000, 20);
    mic(0, 30);
    await flush();
    expect(out.filter((m) => m.type === "user_turn")).toHaveLength(1);
    expect(out.some((m) => m.type === "turn_retracted")).toBe(false);
  });
});

describe("short words while a card waits for a yes or no", () => {
  type Unheard = Extract<import("@agentic/kernel").TraceEntry, { kind: "unheard" }>;
  async function talk(opts: { card?: boolean; bridge?: BridgeLink } = {}) {
    let now = 1_000_000;
    let waits = opts.card ?? true;
    const asked: number[] = [];
    const unheard: Unheard[] = [];
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, undefined, {
      now: () => now,
      ...(opts.bridge ? { bridge: opts.bridge } : {}),
      card: { waiting: (at) => (asked.push(at), waits), isAnswer: (text) => text === "Yes." },
      trace: { record: (e) => void (e.kind === "unheard" && unheard.push(e)) },
    });
    const stt = spyOn(t.worker, "stt");
    t.worker.heard = { text: "Yes.", lang: "en" };
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    const sound = async (frames: number, amp = 9_500) => {
      t.mic(amp, frames);
      t.mic(0, 20);
      await t.flush();
    };
    const turns = () => t.out.flatMap((m) => (m.type === "user_turn" ? [m.text] : []));
    return { ...t, sound, turns, unheard, asked, stt, now, pass: (ms: number) => void (now += ms), answered: () => void (waits = false) };
  }

  test("a clear short yes becomes the user's words, and the card is asked about the moment they began", async () => {
    const t = await talk();
    await t.sound(5);
    expect(t.turns()).toEqual(["Yes."]);
    expect(new Set(t.asked)).toEqual(new Set([t.now]));
    expect(t.unheard).toEqual([]);
  });

  test("anything else heard in a short sound is left out: no turn, and the log says how long it was, not what", async () => {
    const t = await talk();
    t.worker.heard = { text: "Thank you.", lang: "en" };
    await t.sound(5);
    expect(t.turns()).toEqual([]);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "not-an-answer", ms: 160 }]);
    expect(t.out.at(-1)).toEqual({ type: "voice_state", state: "listening" });
    t.worker.heard = { text: "Yes.", lang: "en" };
    await t.sound(5);
    expect(t.turns()).toEqual(["Yes."]);
  });

  test("with no card, a click or a faint sound: nothing is recognized", async () => {
    const none = await talk({ card: false });
    await none.sound(5);
    expect(none.unheard).toEqual([{ kind: "unheard", why: "short", ms: 160 }]);
    const t = await talk();
    await t.sound(3);
    await t.sound(5, 9_400);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "short", ms: 96 }, { kind: "unheard", why: "faint", ms: 160 }]);
    for (const { stt, turns } of [none, t]) {
      expect(stt).toHaveBeenCalledTimes(0);
      expect(turns()).toEqual([]);
    }
  });

  test("while Engine speaks, its own voice cannot answer the card for the user", async () => {
    const t = await talk();
    t.session.announce("Shall I open it?");
    await t.flush();
    t.worker.chunk(24_000);
    await t.sound(5);
    expect(t.stt).toHaveBeenCalledTimes(0);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "engine-busy", ms: 160 }]);
  });

  test("a short word never answers Claude Code's question or goes to it", async () => {
    const answers: string[] = [];
    const bridge: BridgeLink = { connected: true, forward: (x) => answers.push(x) > 0, consumeAnswer: (x) => answers.push(x) > 0, questionWaiting: () => true };
    const asking = await talk({ bridge });
    await asking.sound(5);
    const target = await talk({ bridge: { connected: true, forward: (x) => answers.push(x) > 0 } });
    target.session.handleText(JSON.stringify({ type: "voice_target", target: "claude_code" }));
    await target.sound(5);
    expect(answers).toEqual([]);
  });

  test("a second noise while the first is still being recognized does not slip past the yes or no", async () => {
    const t = await talk();
    const { promise, resolve } = Promise.withResolvers<{ text: string; lang: string }>();
    t.stt.mockImplementation(() => promise);
    const sound = async (frames: number) => {
      t.mic(9_500, frames);
      t.mic(0, 20);
      await t.session.turnTaker?.vadSettled();
    };
    await sound(5);
    await sound(7);
    expect(t.stt).toHaveBeenCalledTimes(2);
    resolve({ text: "Thank you.", lang: "en" });
    await t.flush();
    expect(t.turns()).toEqual([]);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "not-an-answer", ms: 224 }]);
  });

  async function openRecognition(first: number) {
    const t = await talk();
    const open: ((heard: { text: string; lang: string }) => void)[] = [];
    t.stt.mockImplementation(() => new Promise((resolve) => void open.push(resolve)));
    const sound = async (frames: number, amp = 9_500) => {
      t.mic(amp, frames);
      t.mic(0, 20);
      await t.session.turnTaker?.vadSettled();
    };
    await sound(first);
    const hear = async (text: string) => {
      for (const resolve of open.splice(0)) resolve({ text, lang: "en" });
      await t.flush();
    };
    return { ...t, sound, hear };
  }

  test("a second sound that is faint or may be Engine's echo is held to the same limits as the first", async () => {
    const faint = await openRecognition(5);
    await faint.sound(7, 9_400);
    await faint.hear("Yes.");
    expect(faint.turns()).toEqual([]);
    expect(faint.unheard).toEqual([{ kind: "unheard", why: "faint", ms: 224 }]);
    const echo = await openRecognition(5);
    echo.session.turnTaker?.addPlayback(12_000);
    echo.pass(600);
    await echo.sound(7);
    await echo.hear("Yes.");
    expect(echo.turns()).toEqual([]);
    expect(echo.unheard).toEqual([{ kind: "unheard", why: "engine-busy", ms: 224 }]);
  });

  test("a short yes taken back by a faint second sound is not put back by it, and the next yes is heard", async () => {
    const t = await talk();
    await t.sound(5);
    await t.sound(7, 9_400);
    expect(t.turns()).toEqual(["Yes."]);
    expect(t.out.filter((m) => m.type === "turn_retracted")).toHaveLength(1);
    t.pass(4_000);
    const began = spyOn(t.session.gate, "spokenFrom");
    await t.sound(5);
    expect(t.turns()).toEqual(["Yes.", "Yes."]);
    expect(began.mock.calls.map(([, at]) => at)).toEqual([t.now + 4_000]);
  });

  test("ordinary speech after a noise still being recognized stands alone: no noise in front, its own beginning", async () => {
    const t = await openRecognition(5);
    t.pass(700);
    const began = spyOn(t.session.gate, "spokenFrom");
    const before = t.stt.mock.calls[0]![0].length;
    await t.sound(20);
    expect(t.stt.mock.calls.at(-1)![0].length).toBeLessThan(before + 40 * VAD_FRAME);
    await t.hear("Open notes");
    expect(t.turns()).toEqual(["Open notes"]);
    expect(began.mock.calls.map(([, at]) => at)).toEqual([t.now + 700]);
  });

  test("a short sound that interrupts Engine while it thinks does not answer the card", async () => {
    const t = await talk();
    t.worker.heard = { text: "Open notes", lang: "en" };
    await t.sound(20);
    t.pass(4_000);
    t.worker.heard = { text: "Yes.", lang: "en" };
    await t.sound(7);
    expect(t.turns()).toEqual(["Open notes"]);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "engine-busy", ms: 224 }]);
  });

  test("a short sound that began while Engine was thinking does not answer the card, though Engine is done by its end", async () => {
    const t = await talk();
    t.worker.heard = { text: "Open notes", lang: "en" };
    await t.sound(20);
    t.pass(4_000);
    t.worker.heard = { text: "Yes.", lang: "en" };
    t.mic(9_500, 5);
    await t.session.turnTaker?.vadSettled();
    const id = t.out.flatMap((m) => (m.type === "user_turn" ? [m.turn_id] : []))[0]!;
    t.session.turnTaker?.beginReply(id);
    t.session.turnTaker?.endReply(id);
    t.mic(0, 20);
    await t.flush();
    expect(t.turns()).toEqual(["Open notes"]);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "engine-busy", ms: 160 }]);
    await t.sound(5);
    expect(t.turns()).toEqual(["Open notes", "Yes."]);
  });

  test("ordinary speech after a noise still being recognized interrupts Engine as always", async () => {
    const t = await openRecognition(5);
    t.session.turnTaker?.addPlayback(240_000);
    t.pass(700);
    await t.sound(20);
    expect(t.out.filter((m) => m.type === "barge_in")).toHaveLength(1);
  });

  test("a sound that may be the echo of Engine's last word does not answer the card, also when its speech was just stopped", async () => {
    for (const stopped of [false, true]) {
      const t = await talk();
      t.session.announce("Shall I open it?");
      await t.flush();
      t.worker.chunk(24_000);
      t.worker.finishTts();
      await t.flush();
      if (stopped) t.session.handleText(JSON.stringify({ type: "playback_stopped" }));
      else t.pass(1_000);
      t.pass(299);
      await t.sound(5);
      expect(t.turns()).toEqual([]);
      expect(t.unheard).toEqual([{ kind: "unheard", why: "engine-busy", ms: 160 }]);
      t.pass(1);
      await t.sound(5);
      expect(t.turns()).toEqual(["Yes."]);
    }
  });

  test("a card answered, or a talk turned to Claude Code, while the short word is being recognized: the word is dropped", async () => {
    for (const change of ["answered", "claude_code"]) {
      const forwarded: string[] = [];
      const t = await talk({ bridge: { connected: true, forward: (x) => forwarded.push(x) > 0 } });
      t.stt.mockImplementation(async () => {
        if (change === "answered") t.answered();
        else t.session.handleText(JSON.stringify({ type: "voice_target", target: "claude_code" }));
        return { text: "Yes.", lang: "en" };
      });
      await t.sound(5);
      expect(t.turns()).toEqual([]);
      expect(forwarded).toEqual([]);
    }
  });

  test("a short sound that could not be recognized shows no error", async () => {
    const t = await talk();
    t.stt.mockImplementation(async () => Promise.reject(new VoiceWorkerError("worker_error", "stt failed")));
    await t.sound(5);
    expect(t.out.some((m) => m.type === "voice_error")).toBe(false);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "not-an-answer", ms: 160 }]);
  });

  test("a longer sound in which nothing was recognized is logged too", async () => {
    const t = await talk();
    t.worker.heard = { text: " ", lang: "" };
    await t.sound(20);
    expect(t.turns()).toEqual([]);
    expect(t.unheard).toEqual([{ kind: "unheard", why: "no-words", ms: 640 }]);
  });
});

describe("turn trace — who heard and who spoke", () => {
  test("the app's playback counters are traced; a broken report is not", () => {
    const trace: import("@agentic/kernel").TraceEntry[] = [];
    const hub = new VoiceHub({ createWorker: () => new FakeWorker(), idleMs: 0, trace: { record: (e) => void trace.push(e) } });
    const ws = { data: {}, send: () => 1 };
    hub.opened(ws);
    const report = { type: "playback_report", played_ms: 4000, gaps: 1, gap_ms: 300, stalls: 2, stall_ms: 180, page_late_ms: 12, sample_rate: 48_000, mic: true };
    hub.message(ws, JSON.stringify({ ...report, gaps: "many" }));
    hub.message(ws, JSON.stringify(report));
    expect(trace).toEqual([{ kind: "played", ms: 4000, gaps: 1, gapMs: 300, stalls: 2, stallMs: 180, pageLateMs: 12, sampleRate: 48_000, mic: true }]);
    hub.stop();
  });

  test("a reply whose voice fails is not traced as spoken: a warning says so", async () => {
    const worker = new FakeWorker();
    worker.ttsBroken = true;
    const trace: import("@agentic/kernel").TraceEntry[] = [];
    const out: ServerMessage[] = [];
    const session = new VoiceSession({
      send: (m) => void out.push(m),
      sendAudio: () => undefined,
      acquireWorker: () => worker,
      settings: () => DEFAULT_VOICE_SETTINGS,
      trace: { record: (e) => void trace.push(e) },
    });
    sessions.push(session);
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await session.turnTaker?.settled();
        await Promise.resolve();
      }
    };
    session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await flush();
    session.handleBinary(new Uint8Array(new Int16Array(16 * VAD_FRAME).fill(9000).buffer));
    session.handleBinary(new Uint8Array(new Int16Array(10 * VAD_FRAME).buffer));
    await flush();
    const turn = out.find((m) => m.type === "user_turn") as { turn_id: string };
    const spy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Hello there." }));
      await flush();
    } finally {
      spy.mockRestore();
    }
    expect(out).toContainEqual(expect.objectContaining({ type: "voice_error", code: "tts_failed" }));
    expect(trace.some((e) => e.kind === "spoke")).toBe(false);
    expect(trace).toContainEqual({ kind: "voice-warning", message: "reply not spoken: speech with kokoro-en failed (lang en)" });
  });

  describe("a request that goes on after the person allowed it on a card", () => {
    const talking = async () => {
      const worker = new FakeWorker();
      const tap = new ReplyTap();
      const hub = new VoiceHub({ createWorker: () => worker, idleMs: 0, replies: tap });
      const sent: ServerMessage[] = [];
      const ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" && sent.push(JSON.parse(d) as ServerMessage), 1) };
      const tick = async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve();
      };
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      for (let i = 0; i < 100 && !sent.some((m) => m.type === "voice_state" && m.state === "listening"); i++) await tick();
      const states = () => sent.flatMap((m) => (m.type === "voice_state" ? [m.state] : []));
      const labels = () => sent.flatMap((m) => (m.type === "activity" ? [m.label] : []));
      return { worker, tap, hub, ws, sent, tick, states, labels };
    };

    test("shows at once that Engine works, says each sentence as it comes, and stays at work until the end", async () => {
      const t = await talking();
      try {
        t.hub.goOn("c1");
        expect(t.states().at(-1)).toBe("thinking");
        expect(t.labels()).toEqual(["Working…"]);
        expect(await t.hub.inputOf("c1")).toBe("voice");

        t.tap.publish("c1", { type: "delta", text: "Opening Safari." });
        t.tap.publish("c1", { type: "round_end", toolUse: true, tools: ["mac__open_app"] });
        await t.tick();
        expect(t.worker.ttsTexts).toEqual(["Opening Safari."]);
        expect(t.states().at(-1)).toBe("thinking");
        expect(t.labels()).toEqual(["Working…", "Using Mac…"]);

        t.worker.finishTts();
        t.tap.publish("c1", { type: "delta", text: "It is open." });
        t.tap.publish("c1", { type: "round_end", toolUse: false });
        t.tap.publish("c1", { type: "done" });
        t.hub.wentOn("c1", "It is open.");
        await t.tick();
        t.worker.finishTts();
        await t.tick();
        expect(t.worker.ttsTexts).toEqual(["Opening Safari.", "It is open."]);
        expect(t.states().at(-1)).toBe("listening");
      } finally {
        await t.hub.stop();
      }
    });

    test("other news and the answer are both heard, whichever speaks first, and speaking over them stops both", async () => {
      const t = await talking();
      const finish = async () => {
        t.worker.finishTts();
        await t.tick();
      };
      try {
        t.hub.goOn("c1");
        t.tap.publish("c1", { type: "delta", text: "Opening Safari." });
        t.tap.publish("c1", { type: "round_end", toolUse: true, tools: ["mac__open_app"] });
        t.hub.announce("Claude Code is done.");
        await t.tick();
        await finish();
        await finish();
        t.hub.wentOn("c1", "It is open.");
        await t.tick();
        await finish();
        expect(t.worker.ttsTexts).toEqual(["Opening Safari.", "Claude Code is done.", "It is open."]);

        t.worker.ttsTexts = [];
        t.hub.goOn("c2");
        t.hub.announce("Two files changed.");
        await t.tick();
        t.hub.wentOn("c2", "The note is saved.");
        await t.tick();
        expect(t.worker.ttsTexts).toEqual(["Two files changed."]);
        await finish();
        expect(t.worker.ttsTexts).toEqual(["Two files changed.", "The note is saved."]);
        expect(t.worker.ttsCancelled).toBe(0);
        await finish();

        t.worker.ttsTexts = [];
        t.hub.goOn("c3");
        t.hub.announce("Three files changed.");
        await t.tick();
        t.hub.wentOn("c3", "The page is open.");
        t.hub.message(t.ws, JSON.stringify({ type: "playback_stopped" }));
        await t.tick();
        expect(t.worker.ttsTexts).toEqual(["Three files changed."]);
        expect(t.worker.ttsCancelled).toBe(1);
        expect(t.states().at(-1)).toBe("listening");
      } finally {
        await t.hub.stop();
      }
    });

    test("ends quietly when there was nothing to say, and is announced when the voice began only later", async () => {
      const t = await talking();
      try {
        t.hub.goOn("c1");
        t.hub.wentOn("c1");
        expect(t.states().at(-1)).toBe("listening");
        expect(t.worker.ttsTexts).toEqual([]);
        t.hub.wentOn("c2", "It is done.");
        await t.tick();
        expect(t.worker.ttsTexts).toEqual(["It is done."]);
      } finally {
        await t.hub.stop();
      }
    });
  });

  test("records the STT model, the voice asked for, and the stand-in when that voice failed to load", async () => {
    const worker = new FakeWorker();
    const tap = new ReplyTap();
    const trace: import("@agentic/kernel").TraceEntry[] = [];
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, stt: "parakeet-tdt-0.6b-v3-uk", tts: { uk: "zonos3-mini", en: "zonos3-mini", ru: "zonos3-mini" } };
    const hub = new VoiceHub({ createWorker: () => worker, idleMs: 0, replies: tap, settings: () => settings, trace: { record: (e) => void trace.push(e) } });
    const sent: ServerMessage[] = [];
    const ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" && sent.push(JSON.parse(d) as ServerMessage), 1) };
    const tick = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    try {
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      const deadline = Date.now() + 2000;
      while (!sent.some((m) => m.type === "voice_state" && m.state === "listening") && Date.now() < deadline) await Promise.resolve();
      worker.emit({ ev: "warning", message: "zonos3-mini failed to load; using macos-say for en", model: "zonos3-mini", lang: "en", fallback: "macos-say" });
      expect(trace).toContainEqual({ kind: "voice-warning", message: "zonos3-mini failed to load; using macos-say for en" });

      hub.message(ws, new Uint8Array(new Int16Array(16 * VAD_FRAME).fill(9000).buffer));
      hub.message(ws, new Uint8Array(new Int16Array(10 * VAD_FRAME).buffer));
      while (!sent.some((m) => m.type === "user_turn") && Date.now() < deadline) await tick();
      const turn = sent.find((m) => m.type === "user_turn") as { turn_id: string };
      expect(trace).toContainEqual({ kind: "heard", stt: "parakeet-tdt-0.6b-v3-uk", lang: "en" });

      hub.message(ws, JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "c1" }));
      tap.publish("c1", { type: "delta", text: "Hello there. Sec" });
      await tick();
      expect(trace.some((e) => e.kind === "spoke")).toBe(false);
      worker.chunk(2400);
      expect(trace).toContainEqual({ kind: "spoke", tts: "zonos3-mini", lang: "en", fallback: "macos-say" });
      worker.chunk(2400);
      expect(trace.filter((e) => e.kind === "spoke").length).toBe(1);
      expect(sent.filter((m) => m.type === "voice_fallback")).toEqual([{ type: "voice_fallback", model: "zonos3-mini" }]);

      worker.emit({ ev: "loaded", model: "zonos3-mini" });
      expect(hub.fallbackFor("en", "zonos3-mini")).toBeUndefined();
    } finally {
      hub.close(ws);
      hub.stop();
    }
  });
});

describe("VoiceHub in Cloud", () => {
  function cloudHub(speak: () => Promise<void>, bridge?: BridgeLink, settings?: VoiceSettings) {
    const worker = new FakeWorker();
    const cloud: CloudVoice = {
      hearing: () => ({ id: "speech:x", label: "Ex", hear: () => Promise.resolve({ text: "yes", lang: "en" }) }),
      speaking: () => ({ id: "speech:x", label: "Ex", speaks: (lang) => lang !== "uk", speak }),
    };
    const hub = new VoiceHub({ createWorker: () => worker, idleMs: 0, cloud, ...(bridge ? { bridge } : {}), ...(settings ? { settings: () => settings } : {}) });
    const sent: ServerMessage[] = [];
    const ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" && sent.push(JSON.parse(d) as ServerMessage), 1) };
    const until = async (ok: () => boolean) => {
      const deadline = Date.now() + 2000;
      while (!ok() && Date.now() < deadline) await new Promise((r) => setImmediate(r));
      expect(ok()).toBe(true);
    };
    const turns = () => sent.filter((m) => m.type === "user_turn");
    const phrase = () => {
      hub.message(ws, new Uint8Array(new Int16Array(16 * VAD_FRAME).fill(9000).buffer));
      hub.message(ws, new Uint8Array(new Int16Array(30 * VAD_FRAME).buffer));
    };
    const hear = async () => {
      const before = turns().length;
      phrase();
      await until(() => turns().length > before);
    };
    const say = async () => {
      const done = sent.filter((m) => m.type === "speak_done").length;
      await hear();
      const spoken = worker.ttsTexts.length;
      hub.message(ws, JSON.stringify({ type: "speak", turn_id: (turns().at(-1) as { turn_id: string }).turn_id, text: "Hello there." }));
      await until(() => worker.ttsTexts.length > spoken);
      worker.chunk(240);
      worker.finishTts();
      await until(() => sent.filter((m) => m.type === "speak_done").length > done);
    };
    const start = async () => {
      hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "en" }));
      await until(() => sent.some((m) => m.type === "voice_state" && m.state === "listening"));
    };
    const stop = () => (hub.close(ws), hub.stop());
    return { hub, ws, cloud, worker, sent, until, start, phrase, say, stop, told: () => sent.filter((m) => m.type === "voice_fallback").length };
  }

  test("leaving Cloud during a talk loads the model that hears and one voice, not every voice", async () => {
    const t = cloudHub(() => Promise.resolve(), undefined, { ...DEFAULT_VOICE_SETTINGS, added: ["uk", "en"], replyLang: "uk", cloudHears: true });
    try {
      await t.start();
      const before = t.worker.loads.length;
      t.cloud.hearing = () => undefined;
      t.phrase();
      await t.until(() => t.worker.loads.length > before);
      expect(t.worker.loads.at(-1)!.speakFirst).toEqual(["uk"]);
    } finally {
      t.stop();
    }
  });

  test("a yes heard by a cloud service approves a Claude Code request, like one heard on this Mac", async () => {
    const approvals = new VoiceApprovals({ speak: (_text, opts) => (opts.onHeard?.(0), { spoken: true }), timeoutMs: 60_000 });
    const t = cloudHub(() => Promise.resolve(), { connected: false, forward: () => false, consumeAnswer: (...heard) => approvals.answer(...heard) });
    try {
      await t.start();
      const decision = approvals.ask("Bash", JSON.stringify({ command: "git push" }));
      t.phrase();
      expect(await decision).toEqual({ allow: true });
    } finally {
      approvals.cancel();
      t.stop();
    }
  });

  test("a cloud voice that still fails after Try again is reported again", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const t = cloudHub(() => Promise.reject(new Error("down")));
    try {
      await t.start();
      await t.say();
      expect(t.told()).toBe(1);
      await t.say();
      expect(t.told()).toBe(1);
      expect(t.hub.retryFallback("speech:x", Promise.resolve())).toBe(true);
      await t.say();
      expect(t.told()).toBe(2);
    } finally {
      t.stop();
      error.mockRestore();
    }
  });

  test.each(["cloud first", "local first"])("when the local stand-in fails too, the voice that speaks now is named, whatever fails first: %s", async (order) => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const t = cloudHub(() => Promise.reject(new Error("down")));
    try {
      await t.start();
      const kokoro = DEFAULT_VOICE_SETTINGS.tts.en ?? "";
      const localFails = () => t.worker.emit({ ev: "warning", message: "kokoro-en failed", model: kokoro, lang: "en", fallback: "macos-say" });
      if (order === "local first") localFails();
      await t.say();
      if (order === "cloud first") localFails();
      expect(t.hub.voiceHealth().fallbacks).toMatchObject([{ lang: "en", model: "speech:x", fallback: "macos-say" }]);
      t.worker.emit({ ev: "loaded", model: kokoro });
      expect(t.hub.voiceHealth().fallbacks).toMatchObject([{ lang: "en", model: "speech:x", fallback: kokoro }]);
      localFails();
      t.cloud.speaking = () => undefined;
      expect(t.hub.voiceHealth().fallbacks).toMatchObject([{ lang: "en", model: kokoro, fallback: "macos-say" }]);
    } finally {
      t.stop();
      error.mockRestore();
    }
  });

  test("while a cloud voice speaks, a local voice that did not load is not shown as replaced", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const t = cloudHub(() => Promise.resolve());
    try {
      await t.start();
      t.worker.emit({ ev: "warning", message: "kokoro-en failed", model: DEFAULT_VOICE_SETTINGS.tts.en ?? "", lang: "en", fallback: "macos-say" });
      expect(t.hub.voiceHealth().fallbacks).toEqual([]);
      const uk = DEFAULT_VOICE_SETTINGS.tts.uk ?? "";
      t.worker.emit({ ev: "warning", message: "the Ukrainian voice failed", model: uk, lang: "uk", fallback: "macos-say" });
      expect(t.hub.voiceHealth().fallbacks).toMatchObject([{ lang: "uk", model: uk, fallback: "macos-say" }]);
    } finally {
      t.stop();
      error.mockRestore();
    }
  });
});

describe("VoiceSession: ending by voice (spec voice-end-conversation)", () => {
  const userTurn = async (t: ReturnType<typeof setup>): Promise<string> => {
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    return (t.out.filter((m) => m.type === "user_turn").at(-1) as { turn_id: string }).turn_id;
  };
  const started = async () => {
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, new ReplyTap());
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    return t;
  };
  const link = (t: ReturnType<typeof setup>, id: string, sid: string) =>
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: sid }));

  test("only the brain session answering a live spoken turn can end it (typed turns, other sessions cannot)", async () => {
    const t = await started();
    expect(t.session.endAfterReply("typed")).toBe(false);
    const id = await userTurn(t);
    link(t, id, "spoken");
    expect(t.session.endAfterReply("typed")).toBe(false);
    expect(t.session.endAfterReply("spoken")).toBe(true);
    t.session.close();
    expect(t.session.endAfterReply("spoken")).toBe(false);
  });

  test("the goodbye is said, then voice_end goes out after its last frame and the mic is ignored", async () => {
    const t = await started();
    const id = await userTurn(t);
    link(t, id, "s1");
    expect(t.session.endAfterReply("s1")).toBe(true);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Bye!" }));
    await t.flush();
    t.worker.chunk(2400);
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
    t.worker.finishTts();
    await t.flush();
    const types = t.log.filter((x) => x !== "audio");
    expect(types.slice(-2)).toEqual(["speak_done", "voice_end"]);
    expect(t.out.at(-1)).toEqual({ type: "voice_end", reason: "user_asked" });
    expect(t.session.canSpeak).toBe(false);
    const before = t.out.length;
    await userTurn(t);
    expect(t.out.length).toBe(before);
  });

  test("an empty reply still ends it", async () => {
    const t = await started();
    const id = await userTurn(t);
    link(t, id, "s1");
    expect(t.session.endAfterReply("s1")).toBe(true);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "" }));
    await t.flush();
    expect(t.out.at(-1)).toEqual({ type: "voice_end", reason: "user_asked" });
  });

  test("talking over the goodbye keeps the conversation going; the next reply does not end it", async () => {
    const t = await started();
    const id = await userTurn(t);
    link(t, id, "s1");
    expect(t.session.endAfterReply("s1")).toBe(true);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Bye then. See you soon." }));
    await t.flush();
    t.worker.chunk(24000 * 3);
    t.mic(9000, 16);
    await t.flush();
    expect(t.out).toContainEqual({ type: "barge_in" });
    t.mic(0, 10);
    await t.flush();
    const next = (t.out.filter((m) => m.type === "user_turn").at(-1) as { turn_id: string }).turn_id;
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: next, text: "" }));
    await t.flush();
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
    expect(t.session.canSpeak).toBe(true);
  });

  test("a retracted turn's brain cannot end the merged turn", async () => {
    const t = await started();
    const a = await userTurn(t);
    link(t, a, "sA");
    t.mic(9000, 16);
    t.mic(0, 10);
    await t.flush();
    expect(t.out).toContainEqual({ type: "turn_retracted", turn_id: a });
    const b = (t.out.filter((m) => m.type === "user_turn").at(-1) as { turn_id: string }).turn_id;
    expect(b).not.toBe(a);
    link(t, b, "sB");
    expect(t.session.endAfterReply("sA")).toBe(false);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: b, text: "" }));
    await t.flush();
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
  });

  test("a permission question that cuts the goodbye keeps voice on so it can be answered; no stale end is left", async () => {
    const t = await started();
    const id = await userTurn(t);
    link(t, id, "s1");
    expect(t.session.endAfterReply("s1")).toBe(true);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Bye now. Take care." }));
    await t.flush();
    let questionCut = false;
    expect(t.session.announce("Allow this?", { exclusive: true, onHeard: (at) => (questionCut = at === undefined) })).toEqual({ spoken: true });
    await t.flush();
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
    expect(t.session.canSpeak).toBe(true);
    expect(questionCut).toBe(false);
    expect(t.worker.ttsTexts.at(-1)).toBe("Allow this?");
    t.worker.finishTts();
    await t.flush();
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
    const next = await userTurn(t);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: next, text: "" }));
    await t.flush();
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
    expect(t.session.canSpeak).toBe(true);
  });

  test("any announcement that cuts the goodbye keeps the conversation (the user can say goodbye again)", async () => {
    const t = await started();
    const id = await userTurn(t);
    link(t, id, "s1");
    expect(t.session.endAfterReply("s1")).toBe(true);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Bye now. Take care." }));
    await t.flush();
    expect(t.session.announce("Claude Code is done.")).toEqual({ spoken: true });
    await t.flush();
    expect(t.out.some((m) => m.type === "voice_end")).toBe(false);
    expect(t.session.canSpeak).toBe(true);
  });

});

test("ending by voice: while a permission question waits for its answer, the goodbye is not said and voice stays on", async () => {
  const tap = new ReplyTap();
  let waiting = false;
  const worker = new FakeWorker();
  const out: ServerMessage[] = [];
  const session = new VoiceSession({
    send: (m) => out.push(m),
    sendAudio: () => undefined,
    acquireWorker: () => worker,
    settings: () => DEFAULT_VOICE_SETTINGS,
    replies: tap,
    bridge: { connected: false, forward: () => false, consumeAnswer: () => false, questionWaiting: () => waiting },
  });
  sessions.push(session);
  const flush = async () => {
    for (let i = 0; i < 5; i++) {
      await session.turnTaker?.settled();
      await Promise.resolve();
    }
  };
  const mic = (amp: number, frames: number) => session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
  session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await flush();
  mic(9000, 20);
  mic(0, 30);
  await flush();
  const turn = out.find((m) => m.type === "user_turn") as { turn_id: string };
  session.handleText(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "s1" }));
  expect(session.endAfterReply("s1")).toBe(true);
  waiting = true;
  session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Bye!" }));
  await flush();
  expect(worker.ttsTexts).toEqual([]);
  expect(out.some((m) => m.type === "voice_end")).toBe(false);
  expect(session.canSpeak).toBe(true);
});

test("ending by voice + real VoiceApprovals: a permission question that cuts the goodbye is asked in full and answered by voice", async () => {
  const tap = new ReplyTap();
  const worker = new FakeWorker();
  const out: ServerMessage[] = [];
  const session: VoiceSession = new VoiceSession({
    send: (m) => out.push(m),
    sendAudio: () => undefined,
    acquireWorker: () => worker,
    settings: () => DEFAULT_VOICE_SETTINGS,
    replies: tap,
    bridge: { connected: false, forward: () => false, consumeAnswer: () => false, questionWaiting: () => approvals.waiting },
  });
  sessions.push(session);
  const approvals: VoiceApprovals = new VoiceApprovals({ speak: (text, o) => session.announce(text, o), timeoutMs: 5_000, deadlineMs: 10_000 });
  try {
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await session.turnTaker?.settled();
        await Promise.resolve();
      }
    };
    const mic = (amp: number, frames: number) => session.handleBinary(new Uint8Array(new Int16Array(frames * VAD_FRAME).fill(amp).buffer));
    session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await flush();
    mic(9000, 20);
    mic(0, 30);
    await flush();
    const turn = out.find((m) => m.type === "user_turn") as { turn_id: string };
    session.handleText(JSON.stringify({ type: "turn_link", turn_id: turn.turn_id, client_session_id: "s1" }));
    expect(session.endAfterReply("s1")).toBe(true);
    session.handleText(JSON.stringify({ type: "speak", turn_id: turn.turn_id, text: "Bye now. Take care." }));
    await flush();
    expect(worker.ttsTexts).toEqual(["Bye now."]);

    const decision = approvals.ask("Bash", JSON.stringify({ command: "git push" }));
    await flush();
    expect(out.some((m) => m.type === "voice_end")).toBe(false);
    expect(session.canSpeak).toBe(true);
    expect(worker.ttsTexts.at(-1)).toBe("Claude Code wants to run the command git space push.");
    worker.finishTts();
    worker.finishTts();
    await flush();
    expect(worker.ttsTexts.at(-1)).toBe("Say yes or no.");
    worker.finishTts();
    await flush();
    expect(approvals.waiting).toBe(true);
    expect(out.some((m) => m.type === "voice_end")).toBe(false);
    expect(approvals.answer("yes", Date.now() + 1_000)).toBe(true);
    expect(await decision).toEqual({ allow: true });
  } finally {
    approvals.cancel();
  }
});

test("a stopping session takes no new speech: a listener re-asking on cut is refused", async () => {
  const t = setup();
  t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
  await t.flush();
  let reasked: AnnounceResult | undefined;
  t.session.announce("Allow this?", {
    exclusive: true,
    onHeard: (at) => {
      if (at === undefined) reasked = t.session.announce("Allow this?", { exclusive: true });
    },
  });
  await t.flush();
  t.session.handleText(JSON.stringify({ type: "voice_stop" }));
  await t.flush();
  expect(reasked).toEqual({ spoken: false, reason: "Engine voice is not on (no open voice session)" });
});

test("what the user says and what Engine answers never reach the log, with Engine or Claude Code as the target", async () => {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : Bun.inspect(a))).join(" "));
  const keepBytes = (chunk: string | Uint8Array) => {
    lines.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
    return true;
  };
  const spies = [
    ...(["log", "info", "debug", "warn", "error"] as const).map((m) => spyOn(console, m).mockImplementation(keep)),
    spyOn(process.stdout, "write").mockImplementation(keepBytes),
    spyOn(process.stderr, "write").mockImplementation(keepBytes),
  ];
  try {
    const worker = new FakeWorker();
    worker.heard = { text: "my door code is heardsecret", lang: "en" };
    const out: ServerMessage[] = [];
    const replies = new ReplyTap();
    const forwarded: string[] = [];
    const session = new VoiceSession({
      send: (m) => out.push(m),
      sendAudio: () => undefined,
      interim: true,
      acquireWorker: () => worker,
      settings: () => DEFAULT_VOICE_SETTINGS,
      replies,
      bridge: { connected: true, forward: (text) => (forwarded.push(text), true) },
    });
    sessions.push(session);
    const send = (m: unknown) => session.handleText(JSON.stringify(m));
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await session.turnTaker?.settled();
        await Promise.resolve();
      }
    };
    const talk = async () => {
      session.handleBinary(new Uint8Array(new Int16Array(40 * VAD_FRAME).fill(9000).buffer));
      session.handleBinary(new Uint8Array(new Int16Array(30 * VAD_FRAME).buffer));
      await flush();
    };
    send({ type: "voice_start", reply_lang: "en" });
    await flush();
    await talk();
    const turn = out.find((m) => m.type === "user_turn");
    expect(turn?.text).toBe("my door code is heardsecret");
    send({ type: "turn_link", turn_id: turn?.turn_id, client_session_id: "s1" });
    replies.publish("s1", { type: "delta", text: "Noted, the code is replysecret. It is kept" });
    await flush();
    expect(worker.ttsTexts).toEqual(["Noted, the code is replysecret."]);
    replies.publish("s1", { type: "delta", text: " as tailsecret." });
    replies.publish("s1", { type: "round_end", toolUse: false });
    send({ type: "speak", turn_id: turn?.turn_id, text: "Noted, the code is replysecret. It is kept as tailsecret. And finalsecret." });
    while (!out.some((m) => m.type === "speak_done")) {
      worker.finishTts();
      await new Promise<void>((r) => setImmediate(r));
    }
    expect(worker.ttsTexts).toEqual(["Noted, the code is replysecret.", "It is kept as tailsecret.", "And finalsecret."]);

    worker.ttsBroken = true;
    await talk();
    const failing = out.filter((m) => m.type === "user_turn").at(-1);
    expect(failing?.turn_id).not.toBe(turn?.turn_id);
    send({ type: "speak", turn_id: failing?.turn_id, text: "The unsaid part is brokensecret." });
    await flush();
    expect(worker.ttsTexts.at(-1)).toBe("The unsaid part is brokensecret.");
    expect(out).toContainEqual(expect.objectContaining({ type: "voice_error", code: "tts_failed" }));

    send({ type: "voice_target", target: "claude_code" });
    await talk();
    expect(forwarded).toEqual(["my door code is heardsecret"]);
    send({ type: "voice_stop" });
  } finally {
    for (const s of spies) s.mockRestore();
  }
  expect(lines.some((l) => l.startsWith("[voice] session started"))).toBe(true);
  expect(lines.some((l) => l.startsWith("[voice] tts failed:"))).toBe(true);
  expect(lines.filter((l) => /secret/.test(l))).toEqual([]);
});

describe("VoiceHub — a voice that fell back", () => {
  const failed = { ev: "warning", message: "kokoro-en failed to load (OSError); using macos-say for en", model: "kokoro-en", lang: "en", fallback: "macos-say", why: "OSError", during: "loading" } as const;
  const entry = { lang: "en", model: "kokoro-en", fallback: "macos-say", why: "OSError", during: "loading" as const, trying: false };
  async function loaded(): Promise<{ hub: VoiceHub; worker: FakeWorker; settings: { tts: Record<string, string> } }> {
    const worker = new FakeWorker();
    const settings = { ...DEFAULT_VOICE_SETTINGS, tts: { ...DEFAULT_VOICE_SETTINGS.tts, en: "kokoro-en" } };
    const hub = new VoiceHub({ createWorker: () => worker, settings: () => settings });
    await hub.prewarm();
    worker.emit(failed);
    return { hub, worker, settings };
  }
  const tick = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

  test("is listed with its reason while it is the chosen voice, and trying again waits for its files, then clears it", async () => {
    const { hub, worker, settings } = await loaded();
    try {
      expect(hub.voiceHealth().fallbacks).toEqual([entry]);
      settings.tts["en"] = "macos-say";
      expect(hub.voiceHealth().fallbacks).toEqual([]);
      settings.tts["en"] = "kokoro-en";
      expect(hub.retryFallback("holos-uk", Promise.resolve())).toBe(false);
      const files = Promise.withResolvers<void>();
      expect(hub.retryFallback("kokoro-en", files.promise)).toBe(true);
      expect(hub.retryFallback("kokoro-en", files.promise)).toBe(true);
      await tick();
      expect(hub.voiceHealth().fallbacks).toEqual([{ ...entry, trying: true }]);
      expect(worker.loads).toHaveLength(1);
      worker.emit({ ...failed, why: "MemoryError" });
      expect(hub.voiceHealth().fallbacks).toEqual([{ ...entry, why: "MemoryError", trying: true }]);
      const load = worker.ensureLoaded.bind(worker);
      worker.ensureLoaded = async (cfg) => { await load(cfg); worker.emit({ ev: "loaded", model: "kokoro-en" }); };
      files.resolve();
      await tick();
      expect(worker.loads).toHaveLength(2);
      expect(hub.voiceHealth().loaded).toEqual(["kokoro-en"]);
      expect(hub.voiceHealth().fallbacks).toEqual([]);
    } finally {
      hub.stop();
    }
  });

  test("that fails again stays listed with the new reason; a load that throws leaves it ready for another try", async () => {
    const { hub, worker } = await loaded();
    try {
      const load = worker.ensureLoaded.bind(worker);
      worker.ensureLoaded = async (cfg) => { await load(cfg); worker.emit({ ...failed, why: "MemoryError" }); };
      hub.retryFallback("kokoro-en", Promise.resolve());
      await tick();
      expect(hub.voiceHealth().fallbacks).toEqual([{ ...entry, why: "MemoryError" }]);
      worker.ensureLoaded = () => Promise.reject(new Error("worker gone"));
      const quiet = console.error;
      console.error = () => {};
      try {
        hub.retryFallback("kokoro-en", Promise.resolve());
        await tick();
      } finally {
        console.error = quiet;
      }
      expect(hub.voiceHealth().fallbacks).toEqual([{ ...entry, why: "MemoryError" }]);
    } finally {
      hub.stop();
    }
  });

  test("a load that says nothing about the voice, or a worker that dies meanwhile, does not count as the voice being back", async () => {
    const { hub, worker } = await loaded();
    const quiet = console.error;
    console.error = () => {};
    try {
      hub.retryFallback("kokoro-en", Promise.resolve());
      await tick();
      expect(hub.voiceHealth()).toEqual({ fallbacks: [entry], loaded: [] });
      worker.ensureLoaded = () => { worker.emit({ ev: "exited" }); return Promise.reject(new Error("worker gone")); };
      hub.retryFallback("kokoro-en", Promise.resolve());
      await tick();
      expect(hub.voiceHealth()).toEqual({ fallbacks: [entry], loaded: [] });
    } finally {
      console.error = quiet;
      hub.stop();
    }
  });

  test("turning voice off drops the failure, and a retry still waiting for files loads nothing", async () => {
    const worker = new FakeWorker();
    let made = 0;
    const settings = { ...DEFAULT_VOICE_SETTINGS, tts: { ...DEFAULT_VOICE_SETTINGS.tts, en: "kokoro-en" } };
    const hub = new VoiceHub({ createWorker: () => { made += 1; return worker; }, settings: () => settings });
    try {
      await hub.prewarm();
      worker.emit(failed);
      const files = Promise.withResolvers<void>();
      hub.retryFallback("kokoro-en", files.promise);
      hub.setEnabled(false);
      expect(hub.voiceHealth().fallbacks).toEqual([]);
      files.resolve();
      await tick();
      expect([made, worker.loads.length]).toEqual([1, 1]);
    } finally {
      hub.stop();
    }
  });
});

describe("VoiceSession: silence ends the talk", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const MIN = 60_000;
  const started = async (bridge?: BridgeLink, settings: VoiceSettings = DEFAULT_VOICE_SETTINGS) => {
    const t = setup(undefined, settings, new ReplyTap(), { now: () => Date.now(), ...(bridge ? { bridge } : {}) });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    return t;
  };
  type T = Awaited<ReturnType<typeof started>>;
  const ended = (t: T) => t.out.some((m) => m.type === "voice_end");
  const say = async (t: T): Promise<string> => {
    t.mic(9000, 16);
    t.mic(0, 60);
    await t.flush();
    return (t.out.filter((m) => m.type === "user_turn").at(-1) as { turn_id: string }).turn_id;
  };
  const speak = async (t: T, id: string) => {
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Fine." }));
    await t.flush();
    t.worker.finishTts();
    await t.flush();
  };

  test("two minutes without a word end it, not sooner, and the microphone is ignored after", async () => {
    const t = await started();
    jest.advanceTimersByTime(2 * MIN - 1);
    expect(ended(t)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(t.out.at(-1)).toEqual({ type: "voice_end", reason: "silence" });
    expect(t.session.canSpeak).toBe(false);
    const calls = t.worker.vadCalls;
    t.mic(9000, 16);
    expect(t.worker.vadCalls).toBe(calls);
  });

  test("the person picks the minutes, also in the middle of a talk; with never it stays on", async () => {
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, silenceMinutes: 5 };
    const t = await started(undefined, settings);
    jest.advanceTimersByTime(5 * MIN - 1);
    expect(ended(t)).toBe(false);
    settings.silenceMinutes = "never";
    jest.advanceTimersByTime(60 * MIN);
    expect(ended(t)).toBe(false);
    settings.silenceMinutes = 1;
    jest.advanceTimersByTime(MIN);
    expect(ended(t)).toBe(true);
  });

  test("the two minutes count from the end of the answer", async () => {
    const t = await started();
    jest.advanceTimersByTime(MIN + MIN / 2);
    const id = await say(t);
    jest.advanceTimersByTime(MIN / 2);
    await speak(t, id);
    jest.advanceTimersByTime(2 * MIN - 1);
    expect(ended(t)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(ended(t)).toBe(true);
  });

  test("a short noise is not a word and does not keep the microphone open", async () => {
    const t = await started();
    jest.advanceTimersByTime(MIN);
    t.mic(9000, 3);
    t.mic(0, 60);
    await t.flush();
    jest.advanceTimersByTime(MIN);
    expect(ended(t)).toBe(true);
  });

  test("a slow answer keeps the talk open, but a stuck one not past ten minutes", async () => {
    const slow = await started();
    const id = await say(slow);
    slow.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "s1" }));
    jest.advanceTimersByTime(5 * MIN);
    expect(ended(slow)).toBe(false);
    await speak(slow, id);
    expect(slow.worker.ttsTexts).toEqual(["Fine."]);

    const stuck = await started();
    stuck.session.handleText(JSON.stringify({ type: "turn_link", turn_id: await say(stuck), client_session_id: "s2" }));
    jest.advanceTimersByTime(10 * MIN);
    expect(ended(stuck)).toBe(true);
  });

  test("a second question asked over a pending answer still waits for its reply", async () => {
    const t = await started();
    const first = await say(t);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: first, client_session_id: "s1" }));
    jest.advanceTimersByTime(MIN);
    const second = await say(t);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: first, text: "" }));
    await t.flush();
    jest.advanceTimersByTime(5 * MIN);
    expect(ended(t)).toBe(false);
    await speak(t, second);
    expect(t.worker.ttsTexts).toEqual(["Fine."]);
    jest.advanceTimersByTime(2 * MIN);
    expect(ended(t)).toBe(true);
  });

  test("an answer that starts just before the ten minutes is spoken to its end", async () => {
    const t = await started();
    const id = await say(t);
    jest.advanceTimersByTime(10 * MIN - 1000);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Fine." }));
    await t.flush();
    jest.advanceTimersByTime(MIN);
    expect(ended(t)).toBe(false);
  });

  test("unmuting while a long answer plays counts from the end of the sound", async () => {
    const t = await started();
    const id = await say(t);
    t.session.handleText(JSON.stringify({ type: "speak", turn_id: id, text: "Long." }));
    await t.flush();
    t.worker.chunk(24_000 * 180);
    t.worker.finishTts();
    await t.flush();
    t.session.handleText(JSON.stringify({ type: "mute", muted: true }));
    t.session.handleText(JSON.stringify({ type: "mute", muted: false }));
    jest.advanceTimersByTime(4 * MIN);
    expect(ended(t)).toBe(false);
    jest.advanceTimersByTime(MIN);
    expect(ended(t)).toBe(true);
  });

  test("the external agent may say it has started and still work: the talk waits, but not past ten quiet minutes", async () => {
    const t = await started({ connected: true, forward: () => true });
    t.session.handleText(JSON.stringify({ type: "voice_target", target: "claude_code" }));
    t.mic(9000, 16);
    t.mic(0, 60);
    await t.flush();
    const announce = async (text: string) => {
      expect(t.session.announce(text)).toEqual({ spoken: true });
      await t.flush();
      t.worker.finishTts();
      await t.flush();
    };
    await announce("Working on it.");
    jest.advanceTimersByTime(5 * MIN);
    await announce("Done.");
    jest.advanceTimersByTime(10 * MIN - 1);
    expect(ended(t)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(ended(t)).toBe(true);
  });

  test("work the brain handed to an agent keeps the talk open; going back to Engine ends that wait", async () => {
    let working = true;
    const t = await started({ connected: true, forward: () => true, working: () => working });
    jest.advanceTimersByTime(5 * MIN);
    expect(ended(t)).toBe(false);
    working = false;
    jest.advanceTimersByTime(1000);
    expect(ended(t)).toBe(true);

    const u = await started({ connected: true, forward: () => true });
    u.session.handleText(JSON.stringify({ type: "voice_target", target: "claude_code" }));
    u.mic(9000, 16);
    u.mic(0, 60);
    await u.flush();
    u.session.handleText(JSON.stringify({ type: "voice_target", target: "engine" }));
    jest.advanceTimersByTime(2 * MIN);
    expect(ended(u)).toBe(true);
  });

  test("words said just before the ten minutes are over still get their answer", async () => {
    const t = await started();
    const first = await say(t);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: first, client_session_id: "s1" }));
    jest.advanceTimersByTime(10 * MIN - 2000);
    t.mic(9000, 16);
    await t.flush();
    jest.advanceTimersByTime(5000);
    t.mic(0, 60);
    await t.flush();
    expect(t.out.filter((m) => m.type === "user_turn")).toHaveLength(2);
    jest.advanceTimersByTime(5 * MIN);
    expect(ended(t)).toBe(false);
  });

  test("an answer that stops in the middle does not keep the microphone open past ten minutes", async () => {
    const replies = new ReplyTap();
    const t = setup(undefined, DEFAULT_VOICE_SETTINGS, replies, { now: () => Date.now() });
    t.session.handleText(JSON.stringify({ type: "voice_start", reply_lang: "en" }));
    await t.flush();
    const id = await say(t);
    t.session.handleText(JSON.stringify({ type: "turn_link", turn_id: id, client_session_id: "s1" }));
    replies.publish("s1", { type: "delta", text: "Let me look at that. And" });
    await t.flush();
    t.worker.finishTts();
    await t.flush();
    expect(t.worker.ttsTexts).toEqual(["Let me look at that."]);
    jest.advanceTimersByTime(10 * MIN - 1);
    expect(ended(t)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(ended(t)).toBe(true);
  });

  test("a permission question that waits keeps the talk open", async () => {
    const t = await started({ connected: true, forward: () => true, questionWaiting: () => true });
    jest.advanceTimersByTime(5 * MIN);
    expect(ended(t)).toBe(false);
  });

  test("a talk the person stopped is not ended a second time", async () => {
    const t = await started();
    t.session.handleText(JSON.stringify({ type: "voice_stop" }));
    jest.advanceTimersByTime(20 * MIN);
    expect(ended(t)).toBe(false);
  });

  test("a muted talk is not ended; unmuting starts the two minutes again", async () => {
    const t = await started();
    t.session.handleText(JSON.stringify({ type: "mute", muted: true }));
    jest.advanceTimersByTime(30 * MIN);
    expect(ended(t)).toBe(false);
    t.session.handleText(JSON.stringify({ type: "mute", muted: false }));
    jest.advanceTimersByTime(2 * MIN - 1);
    expect(ended(t)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(ended(t)).toBe(true);
  });
});

describe("VoiceHub: the added languages change", () => {
  async function talk(absent: (ids: readonly string[]) => readonly string[] = () => []) {
    const worker = new FakeWorker();
    const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, tts: { ...DEFAULT_VOICE_SETTINGS.tts, en: "pokka" }, added: ["en"] };
    const hub = new VoiceHub({ createWorker: () => worker, idleMs: 0, settings: () => settings, absent });
    const sent: ServerMessage[] = [];
    const ws = { data: {}, send: (d: string | Uint8Array) => (typeof d === "string" && sent.push(JSON.parse(d) as ServerMessage), 1) };
    const until = async (ok: () => boolean) => {
      const deadline = Date.now() + 2000;
      while (!ok() && Date.now() < deadline) await new Promise((r) => setImmediate(r));
      expect(ok()).toBe(true);
    };
    hub.message(ws, JSON.stringify({ type: "voice_start", reply_lang: "auto" }));
    await until(() => sent.some((m) => m.type === "voice_state" && m.state === "listening"));
    const turns = () => sent.filter((m) => m.type === "user_turn");
    const hear = async (text: string, lang: string) => {
      const before = turns().length;
      worker.heard = { text, lang };
      hub.message(ws, new Uint8Array(new Int16Array(16 * VAD_FRAME).fill(9000).buffer));
      hub.message(ws, new Uint8Array(new Int16Array(30 * VAD_FRAME).buffer));
      await until(() => turns().length > before);
    };
    const answer = async (text: string) => {
      const [spoken, done] = [worker.ttsTexts.length, sent.filter((m) => m.type === "speak_done").length];
      hub.message(ws, JSON.stringify({ type: "speak", turn_id: (turns().at(-1) as { turn_id: string }).turn_id, text }));
      await until(() => worker.ttsTexts.length > spoken);
      worker.chunk(240);
      worker.finishTts();
      await until(() => sent.filter((m) => m.type === "speak_done").length > done);
    };
    const cards = () => sent.filter((m) => m.type === "voice_fallback");
    const change = (added: SpokenLang[], tts: VoiceSettings["tts"] = settings.tts) => Object.assign(settings, { added, tts });
    return { worker, hub, sent, hear, answer, cards, change, stop: () => (hub.close(ws), hub.stop()) };
  }

  test("the open talk hears the new language at once and speaks it with its own voice, no longer with the English one", async () => {
    const t = await talk();
    try {
      await t.hear("Jaka jutro będzie pogoda w Krakowie?", "pl");
      await t.answer("Jutro w Krakowie będzie słonecznie i ciepło.");
      t.change(["en", "pl"], { ...t.worker.loads[0]!.tts, pl: "pokka" });
      await t.hub.languagesChanged();
      expect(t.worker.loads.map((l) => l.added)).toEqual([["en"], ["en", "pl"]]);
      await t.hear("A pojutrze, czy będzie padał deszcz?", "pl");
      await t.answer("Pojutrze w Krakowie będzie padał deszcz.");
      expect([t.worker.ttsLangs, t.worker.ttsVoices]).toEqual([["pl", "pl"], ["en", "pl"]]);
    } finally {
      t.stop();
    }
  });

  test("a load that fails is logged, and the talk goes on", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const t = await talk();
    try {
      t.worker.ensureLoaded = () => Promise.reject(new VoiceWorkerError("model_missing", "whisper-large-v3-turbo is not downloaded"));
      t.change(["en", "pl"]);
      await t.hub.languagesChanged();
      expect(error.mock.calls.flat()).toContain("whisper-large-v3-turbo is not downloaded");
      await t.hear("hello again", "en");
      await t.answer("Hello there.");
      expect(t.sent.filter((m) => m.type === "voice_error" || (m.type === "voice_state" && m.state === "error"))).toEqual([]);
    } finally {
      t.stop();
      error.mockRestore();
    }
  });

  test("without a worker nothing is loaded", async () => {
    let built = 0;
    const hub = new VoiceHub({ createWorker: () => (built++, new FakeWorker()) });
    await hub.languagesChanged();
    hub.stop();
    expect(built).toBe(0);
  });

  test.each([["arrives", false, 0], ["fails", true, 1]] as const)("a download Engine has just told about shows no card while it runs; when it %s: %p", async (_, stillAbsent, shown) => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    let missing = true;
    const t = await talk((ids) => (missing ? ids.filter((id) => id === "pokka") : []));
    const { promise, resolve } = Promise.withResolvers<void>();
    try {
      t.change(["en", "pl"], { ...t.worker.loads[0]!.tts, pl: "pokka" });
      const told = t.hub.fetchingTold("pokka", promise);
      t.worker.emit({ ev: "warning", message: "pokka is not downloaded; using macos-say for pl", model: "pokka", lang: "pl", fallback: "macos-say" });
      await t.hub.languagesChanged();
      const say = async () => {
        await t.hear("Jaka jutro będzie pogoda w Krakowie?", "pl");
        await t.answer("Jutro w Krakowie będzie słonecznie i ciepło.");
      };
      await say();
      expect(t.cards()).toHaveLength(0);
      missing = stillAbsent;
      resolve();
      await told;
      await say();
      expect(t.cards()).toHaveLength(shown);
    } finally {
      t.stop();
      error.mockRestore();
    }
  });
});
