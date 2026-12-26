import { expect, test } from "bun:test";
import { MIC_SAMPLE_RATE } from "@agentic/voice-wire";
import { LiveWords } from "./live-words.js";

test("words asked for after the phrase was over are not shown", async () => {
  const shown: string[] = [];
  const words = new LiveWords({
    interim: () => true,
    listen: () => Promise.resolve({ text: "late words", lang: "en" }),
    quietEnd: (_, end) => end,
    prior: () => "en",
    langOf: () => "en",
    onPartial: (text) => shown.push(text),
  });
  words.begin(0, 0);
  words.over();
  await words.soFar(2 * MIC_SAMPLE_RATE);
  expect(shown).toStrictEqual([]);
  words.begin(2 * MIC_SAMPLE_RATE, 2 * MIC_SAMPLE_RATE);
  await words.soFar(4 * MIC_SAMPLE_RATE);
  expect(shown).toStrictEqual(["late"]);
});
