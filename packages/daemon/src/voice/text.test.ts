import { describe, expect, test } from "bun:test";
import { takeMemoryMarks } from "../providers/memory-block.js";
import {
  activityLabel,
  captionText,
  detectLang,
  MAX_CAPTION_CHARS,
  SentenceStream,
  speakableSentences,
  speakableText,
  MAX_SPOKEN_CHARS,
  langForText,
  memoryWriteRound,
  sentenceLang,
} from "./text.js";

describe("detectLang", () => {
  test("uk / ru by letters, Latin → en", () => {
    expect(detectLang("Привіт, як справи?")).toBe("uk");
    expect(detectLang("Это всё")).toBe("ru");
    expect(detectLang("Hello there")).toBe("en");
    expect(detectLang("Привет как дела")).toBe("uk"); // no telling letter: plain default, no tuning
  });
});

describe("speakable text", () => {
  test("strips markdown, code blocks and URLs", () => {
    const raw = "# Title\n\n**Bold** and _it_ with `x`.\n\n```ts\nconst a = 1;\n```\n- item [docs](https://a.b/c) see https://x.y/z";
    const t = speakableText(raw);
    expect(t).not.toMatch(/[#*_`]|https?:|const a/);
    expect(t).toContain("Bold and it with x.");
    expect(t).toContain("item docs see");
  });

  test("keeps at most three sentences", () => {
    expect(speakableSentences("One. Two! Three? Four. Five.")).toEqual(["One.", "Two!", "Three?"]);
  });

  test("keeps at most ~400 characters, cutting a too-long first sentence at a word", () => {
    const long = Array.from({ length: 120 }, () => "word").join(" ") + ".";
    const out = speakableSentences(long);
    expect(out).toHaveLength(1);
    expect(out[0]!.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS + 1);
    expect(out[0]!.endsWith("word…")).toBe(true);
    const s = "a".repeat(250) + ".";
    expect(speakableSentences(`${s} ${s}`)).toEqual([s]);
  });
});

describe("SentenceStream (speak while the reply streams)", () => {
  test("a sentence is released once the next one starts or the round ends", () => {
    const s = new SentenceStream();
    expect(s.push("Hello the")).toEqual([]);
    expect(s.push("re. Sec")).toEqual(["Hello there."]);
    expect(s.push("ond one")).toEqual([]);
    expect(s.endRound()).toEqual(["Second one"]);
  });

  test("a stop alone does not release it: a list marker or inline code can still change it", () => {
    const s = new SentenceStream();
    expect(s.push("Done! ")).toEqual([]);
    expect(s.endRound()).toEqual(["Done!"]);
  });

  test("numbered lists stream in the same order and words as the final text", () => {
    const deltas = ["Here are steps:\n1. ", "Buy milk.\n2. ", "Eggs."];
    const s = new SentenceStream();
    const said = [...deltas.flatMap((d) => s.push(d)), ...s.endRound()];
    expect(said).toEqual(speakableSentences(deltas.join("")));
  });

  for (const full of [
    "If x < 5. Else y > 2. Fine.",
    "Use a <- b. Then c -> d.",
    "When i<n, loop. When i>n, stop. Done.",
    "Use a<b. Then b>c holds. Ok.",
    "Press <Enter. Then> continue. Ok.",
    "Array<string. Hmm> odd. Fine.",
    'See [docs](https://x.com "Read. Now"). Done.',
    'Look ![cat](c.png "A cat. Cute") here. Ok.',
    "Run `npm i. Then go.",
    "See [the docs. Ok.",
    "Here:\n1. **Buy** milk.\n2. Eggs <b>now</b>. See [docs](https://x.com/a). Done!",
    "Так. Ось `код` і <br/> далі. Добре.",
  ]) {
    test(`comparison signs, arrows and unclosed marks never rewrite a spoken sentence: ${full}`, () => {
      for (const step of [1, 3]) {
        const s = new SentenceStream();
        const said: string[] = [];
        for (let i = 0; i < full.length; i += step) said.push(...s.push(full.slice(i, i + step)));
        said.push(...s.endRound());
        expect(said).toEqual(speakableSentences(full));
      }
    });
  }

  test("inline code split across deltas is spoken without backticks", () => {
    const deltas = ["See `a. ", "b` now. Ok."];
    const s = new SentenceStream();
    const said = [...deltas.flatMap((d) => s.push(d)), ...s.endRound()];
    expect(said).toEqual(speakableSentences(deltas.join("")));
  });

  test("markdown and code are cleaned like the final text", () => {
    const s = new SentenceStream();
    expect(s.push("It is **sunny**. ```ts\nconst x = 1;")).toEqual([]);
    expect(s.endRound()).toEqual(["It is sunny."]); // the code is never spoken
  });

  test("a dropped round leaves its unfinished sentence unsaid and the next round starts afresh", () => {
    const s = new SentenceStream();
    expect(s.push("I'll remember that.")).toEqual([]);
    s.dropRound();
    expect([...s.push("Noted."), ...s.endRound()]).toEqual(["Noted."]);
  });

  test("only a round of memory writes alone is a memory-write round", () => {
    expect(memoryWriteRound(["memory_remember"])).toBe(true);
    expect(memoryWriteRound(["memory_forget", "memory_remember"])).toBe(true);
    expect(memoryWriteRound(["memory_search"])).toBe(false);
    expect(memoryWriteRound(["memory_remember", "notion__search"])).toBe(false);
    expect(memoryWriteRound([])).toBe(false);
  });

  test("the budget (3 sentences) holds across rounds", () => {
    const s = new SentenceStream();
    expect(s.push("One. Two. ")).toEqual(["One."]);
    expect(s.endRound()).toEqual(["Two."]);
    expect(s.push("Three. Four. ")).toEqual(["Three."]);
    expect(s.full).toBe(true);
  });
});

describe("the brain's \"used memory\" mark is never spoken", () => {
  test("speakableSentences drops it", () => {
    expect(speakableSentences("You like green tea. ⟦1⟧")).toEqual(["You like green tea."]);
  });

  test("the stream and the final text cut the same sentences around a glued mark (no sentence said twice)", () => {
    const raw = "Done.⟦1⟧Next sentence here.";
    const s = new SentenceStream();
    expect([...s.push(raw), ...s.endRound()]).toEqual(speakableSentences(takeMemoryMarks(raw, 1).text));
    expect(speakableSentences("You like green tea ⟦1⟧.")).toEqual(["You like green tea."]);
  });

  test("SentenceStream: the mark arriving in pieces adds nothing to speech", () => {
    const s = new SentenceStream();
    const out = [...s.push("You like green tea."), ...s.push(" ⟦"), ...s.push("1"), ...s.push("⟧"), ...s.endRound()];
    expect(out).toEqual(["You like green tea."]);
  });
});

describe("SentenceStream property: what streams equals the final text", () => {
  // Realistic reply pieces, combined at random (fixed seed). Any rule in speakableText that can
  // rewrite an already-spoken sentence once later text arrives breaks this.
  const pieces = [
    "Hello there. ", "Here are steps:\n1. ", "Buy milk.\n2. ", "Eggs. ", "**bold.** ", "_it._ ",
    "Run `npm i`. ", "See [docs](https://x.com/a). ", "![img](x.png) ", "x < 5. ", "i<n, ", "b>c. ",
    "a -> b. ", "<b>Tag</b> ok. ", "List<T> type. ", "Wait... ", "Так. ", "Привіт, як справи? ",
    "Это тест. ", "```ts\nconst x = 1;\n```\n", "# Title\n", "> quote. ", "- item one.\n", "| a | b |\n",
    "Cost $5. ", "www.site.com now. ", "Done! ", "10. ten. ", "\n---\n", "See `a. ", "b` now. ",
    'See [docs](https://x.com "Read. Now"). ', 'Look ![cat](c.png "A cat. Cute") here. ',
  ];
  let seed = 42;
  const rnd = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; // 32-bit LCG: no float precision loss
    return (seed >>> 16) % n;
  };
  test("2000 random replies, streamed 1 and 3 characters at a time", () => {
    for (let k = 0; k < 2000; k++) {
      let full = "";
      for (let j = 1 + rnd(8); j > 0; j--) full += pieces[rnd(pieces.length)];
      const want = speakableSentences(full);
      for (const step of [1, 3]) {
        const s = new SentenceStream();
        const said: string[] = [];
        for (let i = 0; i < full.length; i += step) said.push(...s.push(full.slice(i, i + step)));
        said.push(...s.endRound());
        expect({ full, said }).toEqual({ full, said: want });
      }
    }
  });
});

describe("captions", () => {
  test("activityLabel names what the Engine is doing from tool names only", () => {
    expect(activityLabel(["memory_search"])).toBe("Searching memory…");
    expect(activityLabel(["memory_remember", "memory_search"])).toBe("Remembering…");
    expect(activityLabel(["memory_forget"])).toBe("Forgetting…");
    expect(activityLabel(["google-calendar__list_events"])).toBe("Using Google calendar…");
    expect(activityLabel(["something"])).toBe("Working…");
    expect(activityLabel([])).toBe("Working…");
  });

  test("captionText keeps the end of a very long text", () => {
    expect(captionText("short")).toBe("short");
    const long = "a".repeat(MAX_CAPTION_CHARS) + "END";
    const c = captionText(long);
    expect(c.length).toBe(MAX_CAPTION_CHARS);
    expect(c.startsWith("…")).toBe(true);
    expect(c.endsWith("END")).toBe(true);
  });
});

test("langForText: keeps the conversation's language unless the text is mostly the other script", () => {
  expect(langForText("1 draft is ready.", "uk")).toBe("en"); // Latin text, Cyrillic conversation
  expect(langForText("Пора спать", "ru")).toBe("ru"); // same script: the conversation's voice
  expect(langForText("Подзвонити мамі", "en")).toBe("uk"); // Cyrillic text in an English conversation
  expect(langForText("Standup: обговорити план на день", "uk")).toBe("uk"); // mostly Cyrillic
  expect(langForText("Zoom 15:00", "uk")).toBe("en");
  expect(langForText("15:00", "uk")).toBe("uk"); // no letters: keep
  expect(langForText("Підготувати звіт", "ru")).toBe("uk"); // Ukrainian-only letters in a Russian conversation
});

test("sentenceLang: a sentence is judged by its letters outside Latin, if it has any", () => {
  expect(sentenceLang("Відкрив pull request у GitHub.", "uk")).toBe("uk"); // mostly Latin letters, still a Ukrainian sentence
  expect(sentenceLang("Открыл pull request в GitHub.", "ru")).toBe("ru");
  expect(sentenceLang("Зробив commit.", "en")).toBe("uk"); // also when the conversation was in English
  expect(sentenceLang("Готово, смотри GitHub.", "en")).toBe("uk"); // no telling letter, no Cyrillic conversation: detectLang's default
  expect(sentenceLang("Done.", "ru")).toBe("en"); // Latin only
  expect(sentenceLang("Ось переклад.", "en")).toBe("uk");
  expect(sentenceLang("Это всё в GitHub.", "uk")).toBe("ru"); // telling letters still decide within a script
  expect(sentenceLang("Sure, here it is.", "en")).toBe("en");
  expect(sentenceLang("15:00", "uk")).toBe("uk");
});
