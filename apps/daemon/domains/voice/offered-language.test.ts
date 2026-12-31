import { expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import { ReplyTap } from "./reply-tap.js";
import { ME, room, useRooms, type Room } from "./room.test-util.js";
import type { VoiceSettings } from "./session-deps.js";
import { DEFAULT_VOICE_SETTINGS } from "./voice-session.js";

useRooms();

async function talk() {
  const settings: VoiceSettings = { ...DEFAULT_VOICE_SETTINGS, added: ["en", "uk"] };
  const window: string[] = [];
  const t: Room = await room({
    replies: new ReplyTap(),
    settings: () => settings,
    languageWindow: { ask: (lang) => (window.push(`open ${lang}`), "asked"), waits: () => false, close: (lang) => { window.push(`close ${lang}`); } },
  }, false);
  const add = (lang: SpokenLang) => {
    settings.added = [...(settings.added ?? []), lang];
    t.session.languagesChanged();
  };
  let n = 0;
  const hears = async (lang: string, foreign?: SpokenLang) => {
    t.worker.hear = () => Promise.resolve({ text: "what a long phrase", lang, foreign });
    await t.says(ME);
    const id = `c${++n}`;
    t.send({ type: "turn_link", turn_id: t.turns().at(-1)!.turn_id, client_session_id: id });
    return { id, told: t.session.languageOf(id) };
  };
  const speaks = async (seconds: number) => {
    t.send({ type: "speak", turn_id: t.turns().at(-1)!.turn_id, text: "It is warm. Shall I add Russian?" });
    await t.flush();
    t.worker.speaks(seconds);
    t.worker.finish();
    await t.flush();
    t.worker.finish();
    await t.flush();
  };
  const exchange = async (lang: string, foreign?: SpokenLang) => {
    const { told } = await hears(lang, foreign);
    await speaks(1);
    await t.wait(5_000);
    return told;
  };
  return { ...t, window, add, hears, exchange };
}

async function asked() {
  const t = await talk();
  await t.exchange("uk", "ru");
  await t.exchange("uk", "ru");
  expect(t.window).toEqual([]);
  return t;
}

test("the third phrase opens the window once, and nothing is added by going on talking", async () => {
  const t = await asked();
  expect(await t.exchange("uk", "ru")).toStrictEqual({ conversation: "en", offer: undefined, add: "ru" });
  expect(t.window).toEqual(["open ru"]);
  for (let i = 0; i < 4; i++) expect(await t.exchange("uk", "ru")).toBeUndefined();
  await t.exchange("uk");
  expect(t.window).toEqual(["open ru"]);
});

test("mixed speech never opens the window", async () => {
  const t = await talk();
  for (const foreign of ["ru", "ru", undefined, "ru", undefined, "ru", "ru", undefined] as const) await t.exchange("uk", foreign);
  expect(t.window).toEqual([]);
});

test("a language that was added meanwhile is not asked about", async () => {
  const t = await asked();
  t.add("ru");
  expect((await t.exchange("uk", "ru"))?.add).toBeUndefined();
  expect(t.window).toEqual([]);
});

test("a phrase that goes on after its question was prepared takes the window back", async () => {
  const t = await asked();
  expect((await t.hears("uk", "ru")).told?.add).toBe("ru");
  await t.says(ME);
  expect(t.out.some((m) => m.type === "turn_retracted")).toBe(true);
  expect(t.window).toEqual(["open ru", "close ru"]);
});

test("while a cloud service listens there is no such question, and going on in what it heard is offered as before", async () => {
  const t = await talk();
  t.send({ type: "voice_stop" });
  t.send({ type: "voice_start", reply_lang: "auto" });
  await t.flush();
  await t.exchange("en");
  const heard = async () => [await t.exchange("ru"), await t.exchange("ru"), await t.exchange("ru")].map((told) => [told?.offer, told?.add]);
  expect(await heard()).toStrictEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined]]);
  t.worker.sendsAudioAway = true;
  await t.exchange("en");
  expect(await heard()).toStrictEqual([[undefined, undefined], ["ru", undefined], [undefined, undefined]]);
  expect(t.window).toEqual([]);
});

test("the ear is told which languages were asked about", async () => {
  const t = await asked();
  const offered: unknown[] = [];
  t.worker.stt = (_pcm: Int16Array, _prior?: string, opts?: unknown) => (offered.push(opts), t.worker.hear(_pcm));
  await t.exchange("uk", "ru");
  await t.exchange("uk");
  await t.exchange("uk");
  expect(offered[0]).toEqual({ offered: [] });
  expect(offered.at(-1)).toEqual({ offered: ["ru"] });
});
