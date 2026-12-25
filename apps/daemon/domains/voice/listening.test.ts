import { expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import { hearAgain, type Heard } from "./listening.js";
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
