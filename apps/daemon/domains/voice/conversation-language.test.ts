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

const ADDED: SpokenLang[] = ["en", "uk"];

function askingTalk(added: SpokenLang[] = [...ADDED]) {
  const language = new ConversationLanguage();
  let n = 0;
  let now = 0;
  const say = (foreign?: SpokenLang, text = WHOLE, lang: SpokenLang = "uk") => {
    const id = `t${++n}`;
    language.heard({ turnId: id, lang, text, startedAt: (now += 10_000), ...(foreign ? { foreign } : {}) });
    return { id, told: language.ofTurn(id, added) };
  };
  const answer = (id: string, playsFor: number | undefined = 5_000) => {
    const reply = language.reply(id, added);
    reply.add(SENTENCES.uk!, "uk");
    language.replied(id, reply, playsFor === undefined ? undefined : now + playsFor);
  };
  const asks = (foreign?: SpokenLang, text?: string) => {
    const { id, told } = say(foreign, text);
    answer(id);
    return told?.add;
  };
  answer(say().id);
  return { language, added, say, answer, asks };
}

test("three whole phrases in a row in a language that is not added make Engine ask, two do not", () => {
  const { say } = askingTalk();
  expect(say("ru").told).toStrictEqual({ conversation: "uk", offer: undefined });
  expect(say("ru").told).toStrictEqual({ conversation: "uk", offer: undefined });
  expect(say("ru").told).toStrictEqual({ conversation: "uk", offer: undefined, add: "ru" });
});

test("a mixed phrase breaks the row, a word or two neither breaks nor extends it", () => {
  const { asks } = askingTalk();
  expect([asks("ru"), asks("ru"), asks(), asks("ru"), asks("ru")]).toStrictEqual([undefined, undefined, undefined, undefined, undefined]);
  for (let i = 0; i < 10; i++) expect(asks(i % 2 ? "ru" : undefined, "ok then")).toBeUndefined();
  expect(asks("ru")).toBe("ru");
});

test("two languages are counted and refused apart", () => {
  const { asks } = askingTalk();
  expect([asks("ru"), asks("ru"), asks("pl"), asks("ru"), asks("ru"), asks("ru")]).toStrictEqual([undefined, undefined, undefined, undefined, undefined, "ru"]);
  expect([asks("pl"), asks("pl"), asks("pl"), asks("ru"), asks("ru"), asks("ru")]).toStrictEqual([undefined, undefined, "pl", undefined, undefined, undefined]);
});

test("asked once, answered or not, heard to the end or not, Engine does not ask about that language again, and tells the ear so", () => {
  const { language, say, answer, asks } = askingTalk();
  asks("ru");
  asks("ru");
  expect(language.offeredToAdd).toEqual([]);
  const asking = say("ru");
  expect(asking.told?.add).toBe("ru");
  expect(language.ofTurn(asking.id, ADDED)?.add).toBe("ru");
  answer(asking.id, 60_000);
  language.cut(0);
  expect(language.offeredToAdd).toEqual(["ru"]);
  expect([asks("ru"), asks("ru"), asks("ru"), asks("ru")]).toStrictEqual([undefined, undefined, undefined, undefined]);
});

test("a phrase taken back leaves the row and takes its question with it", () => {
  const { language, say } = askingTalk();
  say("ru");
  expect(language.retracted(say("ru").id)).toBeUndefined();
  expect(say("ru").told?.add).toBeUndefined();
  const asking = say("ru");
  expect(asking.told?.add).toBe("ru");
  expect(language.retracted(asking.id)).toBe("ru");
  expect(say("ru").told?.add).toBe("ru");
});

test("once a language is added its row and its question are over", () => {
  const { language, added, say, answer, asks } = askingTalk();
  asks("ru");
  asks("ru");
  const asking = say("ru");
  added.push("ru");
  language.nowAdded(added);
  answer(asking.id);
  added.pop();
  expect([asks("ru"), asks("ru"), asks("ru")]).toStrictEqual([undefined, undefined, "ru"]);
});

test("a phrase still heard as foreign after its language was added asks nothing", () => {
  const { added, asks } = askingTalk();
  asks("ru");
  asks("ru");
  added.push("ru");
  expect(asks("ru")).toBeUndefined();
});

test("never both questions in one reply, and going on in a language is offered only when it is added", () => {
  const { say } = askingTalk(["en", "uk", "pl"]);
  const told = [say("ru", WHOLE, "ru"), say("ru", WHOLE, "ru"), say("ru", WHOLE, "ru"), say(undefined, WHOLE, "de"), say(undefined, WHOLE, "de")].map((s) => [s.told?.offer, s.told?.add]);
  expect(told).toStrictEqual([[undefined, undefined], [undefined, undefined], [undefined, "ru"], [undefined, undefined], [undefined, undefined]]);
  say(undefined, WHOLE, "pl");
  expect(say(undefined, WHOLE, "pl").told).toStrictEqual({ conversation: "uk", offer: "pl" });
});

test("words heard as an added language while another one was spoken do not offer to go on in it", () => {
  const { say } = askingTalk();
  expect([say("ru", WHOLE, "en"), say("ru", WHOLE, "en")].map((s) => s.told?.offer)).toStrictEqual([undefined, undefined]);
});
