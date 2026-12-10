import { describe, expect, test } from "bun:test";
import { detectLang, SentenceStream, speakableSentences, speakableText, MAX_SPOKEN_CHARS } from "./text.js";

describe("detectLang", () => {
  test("uk / ru by letters, Latin → en", () => {
    expect(detectLang("Привіт, як справи?")).toBe("uk");
    expect(detectLang("Это всё")).toBe("ru");
    expect(detectLang("Hello there")).toBe("en");
  });

  test("Russian without ы/э/ъ/ё goes by common words (was heard as uk)", () => {
    expect(detectLang("Привет, как дела")).toBe("ru");
    expect(detectLang("Открой настройки, пожалуйста")).toBe("ru");
    expect(detectLang("Сколько сейчас времени")).toBe("ru");
  });

  test("Ukrainian without і/ї/є/ґ stays uk; no marker words → uk", () => {
    expect(detectLang("Добре, давай зараз")).toBe("uk");
    expect(detectLang("Зроби це, будь ласка")).toBe("uk");
    expect(detectLang("Давай")).toBe("uk");
    expect(detectLang("Давайте почнемо")).toBe("uk");
    expect(detectLang("Хто там")).toBe("uk");
    expect(detectLang("Кто там")).toBe("ru");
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

  test("a trailing space after the stop releases it at once", () => {
    const s = new SentenceStream();
    expect(s.push("Done! ")).toEqual(["Done!"]);
  });

  test("markdown and code are cleaned like the final text", () => {
    const s = new SentenceStream();
    expect(s.push("It is **sunny**. ```ts\nconst x = 1;")).toEqual([]);
    expect(s.endRound()).toEqual(["It is sunny."]); // the code is never spoken
  });

  test("the budget (3 sentences) holds across rounds", () => {
    const s = new SentenceStream();
    expect(s.push("One. Two. ")).toEqual(["One.", "Two."]);
    s.endRound();
    expect(s.push("Three. Four. ")).toEqual(["Three."]);
    expect(s.full).toBe(true);
  });
});
