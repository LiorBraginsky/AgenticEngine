import { beforeAll, expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import { ConversationLanguage, languageOfReplies } from "./conversation-language.js";
import { loadLangStats } from "./text.js";

beforeAll(loadLangStats);

const WHOLE = "one two three four";
const SENTENCES: Partial<Record<SpokenLang, string>> = {
  uk: "Гаразд, зроблю це зараз.",
  ru: "Хорошо, сделаю это сейчас.",
  en: "Sure, I will do it now.",
  de: "Gut, ich mache es jetzt.",
};

function talk(first: SpokenLang) {
  const language = new ConversationLanguage();
  let n = 0;
  let now = 0;
  const say = (lang: SpokenLang, text = WHOLE) => {
    const id = `t${++n}`;
    language.heard({ turnId: id, lang, text, startedAt: (now += 10_000) });
    return { id, told: language.ofTurn(id) };
  };
  const answer = (id: string, langs: SpokenLang | SpokenLang[], playsFor: number | undefined = 5_000) => {
    const reply = language.reply(id, []);
    for (const lang of [langs].flat()) reply.add(SENTENCES[lang]!, lang);
    language.replied(id, reply, playsFor === undefined ? undefined : now + playsFor);
  };
  answer(say(first).id, first);
  return { language, say, answer };
}

for (const [held, other] of [["uk", "ru"], ["en", "de"], ["ru", "uk"]] as const) {
  test(`${held} → ${other}: one phrase changes nothing, the second in a row offers the change, once`, () => {
    const { say, answer } = talk(held);
    expect(say(other).told).toStrictEqual({ conversation: held, offer: undefined });
    const second = say(other);
    expect(second.told).toStrictEqual({ conversation: held, offer: other });
    answer(second.id, held);
    say(held);
    say(other);
    expect(say(other).told).toStrictEqual({ conversation: held, offer: undefined });
  });
}

test("an offer that was not heard to its end is made again", () => {
  const { say, answer } = talk("uk");
  say("ru");
  answer(say("ru").id, "uk", 15_000);
  const next = say("ru");
  expect(next.told?.offer).toBe("ru");
  answer(next.id, "uk");
  expect(say("ru").told?.offer).toBeUndefined();
});

test("an offer whose sound was stopped is made again, also when the person speaks much later", () => {
  const { language, say, answer } = talk("uk");
  say("ru");
  answer(say("ru").id, "uk", 5_000);
  language.cut(31_000);
  expect(say("ru").told?.offer).toBe("ru");
});

test("an answer given over the last word of the offer is an answer to it", () => {
  const { language, say, answer } = talk("uk");
  say("ru");
  answer(say("ru").id, "uk", 10_500);
  language.cut(40_000);
  say("uk", "no");
  say("ru");
  expect(say("ru").told?.offer).toBeUndefined();
});

test("an offer taken up can be made again after the conversation went back", () => {
  const { say, answer } = talk("uk");
  say("ru");
  answer(say("ru").id, "uk");
  answer(say("ru").id, "ru");
  answer(say("uk").id, "uk");
  say("ru");
  expect(say("ru").told).toStrictEqual({ conversation: "uk", offer: "ru" });
});

test("a refusal is about one language: another one is still offered", () => {
  const { say, answer } = talk("uk");
  say("ru");
  answer(say("ru").id, "uk");
  say("en");
  expect(say("en").told?.offer).toBe("en");
});

test("phrases with the conversation's own language between them are not in a row", () => {
  const { say } = talk("uk");
  say("ru");
  say("uk");
  expect(say("ru").told?.offer).toBeUndefined();
});

test("a word or two neither offers a change nor breaks the row", () => {
  const { say } = talk("uk");
  say("ru", "ok");
  expect(say("ru", "yes please").told?.offer).toBeUndefined();
  say("ru");
  say("uk", "ok");
  expect(say("ru").told?.offer).toBe("ru");
});

test("asked twice about one turn, it gives one answer", () => {
  const { language, say } = talk("uk");
  say("ru");
  const { id } = say("ru");
  expect(language.ofTurn(id)?.offer).toBe("ru");
});

test("a phrase that went on takes its offer back, and the whole phrase makes it", () => {
  const { language, say } = talk("uk");
  say("ru");
  const cut = say("ru");
  expect(cut.told?.offer).toBe("ru");
  language.retracted(cut.id);
  expect(say("ru").told?.offer).toBe("ru");
});

test("a reply in another language that the person does not take up is undone by their next two phrases", () => {
  const { language, say, answer } = talk("en");
  answer(say("en").id, ["de", "de"]);
  expect(language.current).toBe("de");
  say("en");
  expect(language.current).toBe("de");
  expect(say("en").told).toStrictEqual({ conversation: "en", offer: undefined });
});

test("a reply that quotes another language beside its own words does not move the conversation, however the phrase was heard", () => {
  const { language, say, answer } = talk("uk");
  answer(say("ru").id, ["uk", "ru"]);
  expect(language.current).toBe("uk");
  answer(say("ru").id, ["ru", "uk"]);
  expect(language.current).toBe("uk");
});

for (const [held, other] of [["uk", "ru"], ["en", "de"]] as const) {
  test(`${held} → ${other}: a request answered with one sentence is taken up by the person's next phrase`, () => {
    const { say, answer } = talk(held);
    answer(say(held).id, other);
    expect(say(other).told).toStrictEqual({ conversation: other, offer: undefined });
  });
}

test("one sentence in a language nobody used is not a change of language", () => {
  const { language, say, answer } = talk("uk");
  const reply = language.reply(say("ru").id, []);
  reply.add("Іван пише тобі: «Мы приедем завтра вечером».", "kk");
  language.replied("t2", reply, undefined);
  expect(language.current).toBe("uk");
  answer(say("uk").id, "uk");
  expect(language.current).toBe("uk");
});

test("a sentence without a word says nothing about the language", () => {
  const { language, say } = talk("uk");
  const { id } = say("uk");
  const reply = language.reply(id, []);
  reply.add("1, 2, 3.", "ru");
  language.replied(id, reply, undefined);
  expect(say("ru").told).toStrictEqual({ conversation: "uk", offer: undefined });
});

test("half a phrase that went on takes back what it did to the language", () => {
  const { language, say, answer } = talk("uk");
  answer(say("uk").id, ["ru", "ru"]);
  say("uk");
  const half = say("uk");
  expect(language.current).toBe("uk");
  language.retracted(half.id);
  expect(language.current).toBe("ru");
});

test("phrases that Engine does not answer move the conversation with the second in a row", () => {
  const { language } = talk("en");
  language.heard({ turnId: "a", lang: "uk", text: WHOLE, startedAt: 0 }, false);
  expect(language.current).toBe("en");
  language.heard({ turnId: "b", lang: "uk", text: WHOLE, startedAt: 0 }, false);
  expect(language.current).toBe("uk");
});

test("the language of earlier replies is the one most of them are in, each read apart", () => {
  const uk = ["Завтра буде тепло, без дощу.", "Привіт! Усе добре, а як ти?"];
  expect(languageOfReplies(["Да, я тут и слышу тебя.", ...uk], [])).toBe("uk");
  expect(languageOfReplies(["Good morning.", ...uk], ["uk"])).toBe("uk");
  expect(languageOfReplies(["OK"], [])).toBeUndefined();
});

test("speech that answers no turn does not move the conversation", () => {
  const { language, answer } = talk("uk");
  answer("announcement", "en");
  expect(language.current).toBe("uk");
});

test("before the first reply the conversation is in the language last heard", () => {
  const language = new ConversationLanguage();
  language.heard({ turnId: "a", lang: "ru", text: WHOLE, startedAt: 0 });
  language.heard({ turnId: "b", lang: "uk", text: WHOLE, startedAt: 0 });
  expect(language.current).toBe("uk");
});
