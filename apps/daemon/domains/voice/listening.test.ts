import { expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import { asOnePhrase, foreignByText, hearAgain, type Heard } from "./listening.js";
import { loadLangStats } from "./text.js";

const asked: string[] = [];
const hear = (reply: Heard) => (model: string, lang: SpokenLang): Promise<Heard> => {
  asked.push(`${model}/${lang}`);
  return Promise.resolve(reply);
};

async function run(first: Heard, second: Heard, known: SpokenLang[] = ["uk", "en"]): Promise<[Heard, string[]]> {
  asked.length = 0;
  return [await hearAgain(first, { listen: { uk: "uk-ears" }, known, hear: hear(second) }), [...asked]];
}

test("the language's own model has the last word", async () => {
  expect(await run({ text: "привит", lang: "uk" }, { text: "привіт", lang: "uk" })).toEqual([{ text: "привіт", lang: "uk" }, ["uk-ears/uk"]]);
});

test("a listening model that names no language: the text tells it", async () => {
  await loadLangStats();
  const said = { text: "Привіт, як у тебе справи сьогодні?", lang: "" };
  expect(await run(said, { text: "Привіт, як справи?", lang: "" })).toEqual([{ text: "Привіт, як справи?", lang: "uk" }, ["uk-ears/uk"]]);
});

test("another language, silence, or a second model that heard nothing: the first text stays", async () => {
  expect(await run({ text: "hello", lang: "en" }, { text: "x", lang: "en" })).toEqual([{ text: "hello", lang: "en" }, []]);
  expect(await run({ text: "", lang: "uk" }, { text: "x", lang: "uk" })).toEqual([{ text: "", lang: "uk" }, []]);
  expect((await run({ text: "так", lang: "uk" }, { text: " ", lang: "uk" }))[0]).toEqual({ text: "так", lang: "uk" });
});

test("the language that is not added stays with the phrase when a second model hears it", async () => {
  const [second] = await run({ text: "привит как дела", lang: "uk", foreign: "ru" }, { text: "привіт як діла", lang: "uk" });
  expect(second).toEqual({ text: "привіт як діла", lang: "uk", foreign: "ru" });
  const [silent] = await run({ text: "привит", lang: "uk", foreign: "ru" }, { text: "", lang: "uk" });
  expect(silent.foreign).toBe("ru");
  const [later] = await run({ text: "привит", lang: "uk" }, { text: "привит", lang: "uk", foreign: "ru" });
  expect(later.foreign).toBe("ru");
});

const MIXED = [
  "Слухай, а що воно таке взагалі, я не понімаю.",
  "Та нічого страшного потом зробим.",
  "Короче, давай зробимо так, як ти казав.",
  "Він все врем'я опаздує на зустрічі.",
  "Відкрий, пожалуйста, той документ, що я скидував.",
  "Мені надо подивитися, що там на работе получилось.",
  "Скажи ще раз, бо я прослухав.",
  "Короче, дай зробимо так, як твій каза.",
];

test("an ear that names no language: the text tells one that is not added, and mixed speech is not one", async () => {
  await loadLangStats();
  const foreign = (text: string, added: SpokenLang[] = ["en", "uk"]) => foreignByText({ text, lang: "" }, added).foreign;
  expect(["Какая завтра будет погода в городе?", "Объясни мне коротко, что это такое."].map((t) => foreign(t))).toEqual(["ru", "ru"]);
  expect(MIXED.map((t) => foreign(t))).toEqual(MIXED.map(() => undefined));
  expect(foreign("Какая завтра будет погода в городе?", ["en", "uk", "ru"])).toBeUndefined();
  expect(foreign("")).toBeUndefined();
  expect(foreignByText({ text: "Какая завтра будет погода?", lang: "uk" }, ["en", "uk"]).foreign).toBeUndefined();
});

test("a phrase in parts is in a language that is not added only when every whole part is", () => {
  const part = (text: string, foreign?: SpokenLang): Heard => ({ text, lang: text === "" ? "" : "uk", foreign });
  const long = "one two three";
  expect(asOnePhrase([part(long, "ru"), part("yes")])).toEqual({ text: "one two three yes", lang: "uk", foreign: "ru" });
  expect(asOnePhrase([part(long, "ru"), part("")])).toEqual({ text: long, lang: "", foreign: "ru" });
  expect(asOnePhrase([part(long), part(long, "ru")]).foreign).toBeUndefined();
  expect(asOnePhrase([part(long, "ru"), part(long)]).foreign).toBeUndefined();
  expect(asOnePhrase([part("yes", "ru")]).foreign).toBe("ru");
});
