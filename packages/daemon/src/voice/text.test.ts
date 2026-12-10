import { describe, expect, test } from "bun:test";
import { detectLang, speakableSentences, speakableText, MAX_SPOKEN_CHARS } from "./text.js";

describe("detectLang (the spike's letter rule)", () => {
  test("uk / ru / other Cyrillic / Latin", () => {
    expect(detectLang("Привіт, як справи?")).toBe("uk");
    expect(detectLang("Это всё")).toBe("ru");
    expect(detectLang("Привет как дела")).toBe("uk"); // no distinctive letter: Cyrillic → uk
    expect(detectLang("Hello there")).toBe("en");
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
