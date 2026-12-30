import { isWholePhrase } from "./text.js";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { beforeAll, describe, expect, test } from "bun:test";
import { SpokenLang } from "@agentic/voice-wire";
import { takeMemoryMarks } from "../providers/index.js";
import {
  activityLabel,
  captionText,
  identifyLang,
  loadLangStats,
  MAX_CAPTION_CHARS,
  SentenceStream,
  speakableSentences,
  speakableText,
  MAX_SPOKEN_PIECE_CHARS,
  memoryWriteRound,
  notYetSaid,
} from "./text.js";

describe("speakable text", () => {
  test("strips markdown, code blocks and URLs", () => {
    const raw = "# Title\n\n**Bold** and _it_ with `x`.\n\n```ts\nconst a = 1;\n```\n- item [docs](https://a.b/c) see https://x.y/z";
    const t = speakableText(raw);
    expect(t).not.toMatch(/[#*_`]|https?:|const a/);
    expect(t).toContain("Bold and it with x.");
    expect(t).toContain("item docs see");
  });

  test("speaks the whole reply, however many sentences it has", () => {
    expect(speakableSentences("One. Two! Three? Four. Five.")).toEqual(["One.", "Two!", "Three?", "Four.", "Five."]);
    const s = "a".repeat(250) + ".";
    expect(speakableSentences(`${s} ${s}`)).toEqual([s, s]);
  });

  test("a very long sentence is spoken in pieces split at spaces, every word kept", () => {
    const long = Array.from({ length: 120 }, (_, i) => `w${i}`).join(" ") + ".";
    const out = speakableSentences(long);
    expect(out.length).toBeGreaterThan(1);
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_SPOKEN_PIECE_CHARS);
    expect(out.join(" ")).toBe(long);
    const noSpaces = "x".repeat(900);
    expect(speakableSentences(noSpaces)).toEqual(["x".repeat(400), "x".repeat(400), "x".repeat(100)]);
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
    expect(s.endRound()).toEqual(["It is sunny."]);
  });

  test("a dropped round leaves its unfinished sentence unsaid and the next round starts afresh", () => {
    const s = new SentenceStream();
    expect(s.push("I'll remember that.")).toEqual([]);
    s.dropRound();
    expect([...s.push("Noted."), ...s.endRound()]).toEqual(["Noted."]);
  });

  test("a long sentence starts at its first comma that is far enough in, and every word is said once", () => {
    for (const [full, opening] of [
      ["Tomorrow in Lviv it will be sunny, about twenty degrees, with a light wind. Take a hat.", "Tomorrow in Lviv it will be sunny,"],
      ["Так, завтра у Львові буде сонячно, близько двадцяти градусів. Гарного дня!", "Так, завтра у Львові буде сонячно,"],
      ["**Three things** wait for you today:\n1. Milk.\n2. Eggs.", "Three things wait for you today:"],
      ["The trip costs 3,000 dollars at 10:30, if you book it now.", "The trip costs 3,000 dollars at 10:30,"],
    ] as const) {
      for (const step of [1, 3]) {
        const s = new SentenceStream();
        const said: string[] = [];
        for (let i = 0; i < full.length; i += step) said.push(...s.push(full.slice(i, i + step)));
        said.push(...s.endRound());
        expect(said[0]).toBe(opening);
        expect(said.join(" ")).toBe(speakableSentences(full).join(" "));
        expect(notYetSaid(said, speakableSentences(full))).toEqual([]);
      }
    }
  });

  test("a long sentence starts before the rest of it is written", () => {
    const s = new SentenceStream();
    expect(s.push("Tomorrow in Lviv it will be sunny,")).toEqual([]);
    expect(s.push(" about")).toEqual(["Tomorrow in Lviv it will be sunny,"]);
    expect(s.push(" twenty degrees, with")).toEqual([]);
    expect(s.endRound()).toEqual(["about twenty degrees, with"]);
    expect(s.push("After the tool the answer starts early too, as")).toEqual(["After the tool the answer starts early too,"]);
  });

  test("a sentence does not start early where later text could still change it, or where its language is not clear yet", () => {
    for (const raw of ["Open [the docs of the project, all", "Then run `bun run check now, then", "Press the <Enter key of the keyboard, then"]) {
      expect(new SentenceStream().push(raw)).toEqual([]);
    }
    expect(new SentenceStream(undefined, () => false).push("Tomorrow in Lviv it will be sunny, about")).toEqual([]);
  });

  test("the final text adds only what the started sentence still lacks", () => {
    const opening = "Tomorrow in Lviv it will be sunny,";
    expect(notYetSaid([opening], [`${opening} about twenty degrees.`, "Bye."])).toEqual(["about twenty degrees.", "Bye."]);
  });

  test("what was said is not said again when the final text differs in marks, or when the sentence was cut into pieces for its length", () => {
    const said = ["Tomorrow in Lviv it will be sunny,", "about twenty degrees."];
    for (const final of ["Tomorrow in Lviv, it will be sunny, about twenty degrees.", "Tomorrow in Lviv it will be sunny — about twenty degrees.", "tomorrow in “Lviv” it will be sunny, about twenty degrees."]) {
      expect(notYetSaid(said, [final])).toEqual([]);
      expect(notYetSaid(said.slice(0, 1), [final])).toEqual(["about twenty degrees."]);
    }
    const list = `Here is the full list of what you asked me about: ${Array.from({ length: 60 }, (_, i) => `thing number ${i}`).join(", ")}. Done.`;
    const s = new SentenceStream();
    const spoken = [...s.push(list), ...s.endRound()];
    expect(spoken.length).toBeGreaterThan(3);
    expect(notYetSaid(spoken, speakableSentences(list))).toEqual([]);
    expect(notYetSaid(spoken.slice(0, 2), speakableSentences(list)).join(" ")).toBe(spoken.slice(2).join(" "));
  });

  test("a short word said in another round does not eat the beginning of a longer one", () => {
    expect(notYetSaid(["Tomorrow in Lviv it will be sunny,", "No."], ["Tomorrow in Lviv it will be sunny, nobody doubts it."])).toEqual(["nobody doubts it."]);
    const other = "I looked at the whole week for the carpenter.";
    expect(notYetSaid(["I looked at the whole week for the car,"], [other])).toEqual([other]);
  });

  test("a time or a number is not cut at a full-width mark", () => {
    const s = new SentenceStream();
    expect(s.push("明天下午的项目会议将在上海办公室三楼的大会议室里举行时间是10：")).toEqual([]);
    expect(s.push("30，请")).toEqual(["明天下午的项目会议将在上海办公室三楼的大会议室里举行时间是10：30，"]);
  });

  test("a dropped round does not cut the next one", () => {
    const s = new SentenceStream();
    expect(s.push("I will remember that you like tea, and")).toEqual(["I will remember that you like tea,"]);
    s.dropRound();
    expect(s.push("Tomorrow in Lviv it will be sunny, about")).toEqual(["Tomorrow in Lviv it will be sunny,"]);
    expect(s.endRound()).toEqual(["about"]);
  });

  test("only a round of memory writes alone is a memory-write round", () => {
    expect(memoryWriteRound(["memory_remember"])).toBe(true);
    expect(memoryWriteRound(["memory_forget", "memory_remember"])).toBe(true);
    expect(memoryWriteRound(["memory_search"])).toBe(false);
    expect(memoryWriteRound(["memory_remember", "notion__search"])).toBe(false);
    expect(memoryWriteRound([])).toBe(false);
  });

  test("every sentence of every round is spoken: no budget", () => {
    const s = new SentenceStream();
    expect(s.push("One. Two. ")).toEqual(["One."]);
    expect(s.endRound()).toEqual(["Two."]);
    expect(s.push("Three. Four. Five. ")).toEqual(["Three.", "Four."]);
    expect(s.endRound()).toEqual(["Five."]);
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

  test("SentenceStream: a mark with a look-alike bracket hides no words after it, wherever the stream cuts it", () => {
    for (const reply of ["You like tea. ⟦1⟩, and also coffee.", "You like tea. ⟦1⟩**Next** step is water.", "You like tea ⟦⟦1⟧⟧. Water ⟦2] too."]) {
      const s = new SentenceStream();
      expect([...[...reply].flatMap((c) => s.push(c)), ...s.endRound()].join(" ")).toBe(speakableSentences(reply).join(" "));
    }
  });

  test("SentenceStream: the mark arriving in pieces adds nothing to speech", () => {
    const s = new SentenceStream();
    const out = [...s.push("You like green tea."), ...s.push(" ⟦"), ...s.push("1"), ...s.push("⟧"), ...s.endRound()];
    expect(out).toEqual(["You like green tea."]);
  });
});

describe("SentenceStream property: what streams equals the final text", () => {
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
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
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
    expect(activityLabel(["add_language"])).toBe("Asking to add a language…");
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

test("the wire carries exactly the languages the catalogue offers", () => {
  expect([...SpokenLang.options].sort()).toEqual([...VOICE_LANGUAGES].sort());
});

test("sentences end at the full stops of Chinese, Japanese, Hindi and Arabic too", () => {
  expect(speakableSentences("你好。今天天气很好！走吧？")).toEqual(["你好。", "今天天气很好！", "走吧？"]);
  expect(speakableSentences("नमस्ते। आप कैसे हैं?")).toEqual(["नमस्ते।", "आप कैसे हैं?"]);
  expect(speakableSentences("كيف حالك؟ أنا بخير.")).toEqual(["كيف حالك؟", "أنا بخير."]);
});

describe("identifyLang", () => {
  const withoutStats: [string, SpokenLang | undefined, SpokenLang][] = [
    ["Підготувати звіт", "ru", "uk"],
    ["Подзвонити мамі", "ru", "uk"],
    ["Ні, не треба", "ru", "uk"],
    ["Я тут і чую тебе.", "ru", "uk"],
    ["Мені треба подумати.", "ru", "uk"],
    ["Это всё в GitHub.", "uk", "ru"],
    ["Музыка выключена.", "uk", "ru"],
    ["Билеты куплены.", "uk", "ru"],
    ["Привіт, як справи?", undefined, "uk"],
    ["Hello there", undefined, "en"],
    ["1 draft is ready.", "uk", "en"],
    ["Zoom 15:00", "uk", "en"],
    ["Done.", "ru", "en"],
    ["Sure, here it is.", "en", "en"],
    ["Подзвонити мамі", "en", "uk"],
    ["Відкрив pull request у GitHub.", "uk", "uk"],
    ["Открыл pull request в GitHub.", "ru", "ru"],
    ["Зробив commit.", "en", "uk"],
    ["Standup: обговорити план на день", "uk", "uk"],
    ["15:00", "uk", "uk"],
    ["2×2", "ru", "ru"],
    ["15:00", undefined, "en"],
  ];

  test("alphabets and the conversation decide these, with or without statistics", () => {
    for (const [text, conversation, lang] of withoutStats) expect([text, identifyLang(text, [conversation])]).toEqual([text, lang]);
  });

  describe("with statistics", () => {
    beforeAll(loadLangStats);

    test("the cases above still hold", () => {
      for (const [text, conversation, lang] of withoutStats) expect([text, identifyLang(text, [conversation])]).toEqual([text, lang]);
    });

    test("a text without letters goes on in the language of the conversation, whichever it is", () => {
      for (const lang of ["uk", "de", "ko", "ar"] as const) {
        expect(identifyLang("1, 2, 3, 4, 5, 6, 7, 8, 9, 10.", [lang, "en"])).toBe(lang);
      }
    });

    test("a text that is plainly one language is that language, whatever the conversation is in", () => {
      expect(identifyLang("Конечно, давай поговорим по-русски.", ["uk"])).toBe("ru");
      expect(identifyLang("Привет! Чем могу помочь?", ["uk"])).toBe("ru");
      expect(identifyLang("Сегодня у тебя три встречи.", ["uk"])).toBe("ru");
      expect(identifyLang("Готово, смотри GitHub.", ["en"])).toBe("ru");
      expect(identifyLang("Так, звичайно.", ["ru"])).toBe("uk");
      expect(identifyLang("Все зроблено, дивись результат.", ["ru"])).toBe("uk");
    });

    test("every offered language is recognised from a plain sentence", () => {
      const said: [string, SpokenLang][] = [
        ["Das Wetter ist heute sehr schön.", "de"], ["Dobrze, przypomnę ci jutro rano.", "pl"], ["¿Qué tiempo hace hoy en Madrid?", "es"],
        ["Quel temps fait-il aujourd'hui à Paris ?", "fr"], ["今日の天気はとてもいいです。", "ja"], ["今天天气很好。", "zh"], ["오늘 날씨가 좋습니다.", "ko"],
        ["שלום, מה שלומך?", "he"], ["مرحبا، كيف حالك؟", "ar"], ["आज मौसम अच्छा है।", "hi"], ["Καλημέρα, τι κάνεις;", "el"], ["วันนี้อากาศดี", "th"],
      ];
      for (const [text, lang] of said) expect([text, identifyLang(text, ["en"])]).toEqual([text, lang]);
    });

    test("an added language the statistics do not know is not taken for its neighbour", () => {
      const said: [string, SpokenLang][] = [["Kakvo je vrijeme danas?", "hr"], ["Kakšno je danes vreme?", "sl"], ["Bagaimana cuaca hari ini?", "ms"]];
      for (const [text, lang] of said) {
        expect([text, identifyLang(text, ["en", lang])]).toEqual([text, lang]);
        expect(identifyLang("Your meeting is at ten.", [lang, "en"])).toBe("en");
        expect(identifyLang("Sure, done.", ["en", lang])).toBe("en");
      }
    });

    test("an added language the statistics do not know does not take sentences with letters it does not use", () => {
      for (const lang of ["hr", "sl", "ms"] as const) {
        expect(identifyLang("I had crème brûlée with Zoë.", ["en", lang])).toBe("en");
        expect(identifyLang("Erdoğan met Macron.", ["en", lang])).toBe("en");
        expect(identifyLang("Je suis allé à la plage hier.", ["en", lang])).toBe("fr");
        expect(identifyLang("Ich möchte später essen.", ["en", lang])).toBe("de");
      }
    });

    test("short English stays English whatever other Latin languages exist", () => {
      for (const text of ["Sure, done.", "No problem.", "Timer set for ten minutes.", "I saved it.", "Goodbye!", "On it.", "Done.", "Your meeting is at ten.", "Note added.", "All set.", "Playing music.", "Reminder set."]) {
        expect([text, identifyLang(text, ["en"])]).toEqual([text, "en"]);
      }
    });

    test("a borrowed name or an accent does not take a sentence away from the language of the conversation", () => {
      for (const text of ["Meeting with José at ten.", "Pokémon is a game series.", "My fiancé called.", "Björk released a new album.", "Søren replied to your email.", "São Paulo is large.", "I sent it to André.", "The café opens at nine.", "José."]) {
        expect([text, identifyLang(text, ["en"])]).toEqual([text, "en"]);
      }
      expect(identifyLang("Meeting with José at ten.", ["en", "fr"])).toBe("en");
      expect(identifyLang("My fiancé called.", ["en", "fr"])).toBe("en");
      expect(identifyLang("Je suis allé à la plage hier.", ["en"])).toBe("fr");
      expect(identifyLang("Ich möchte später essen.", ["en"])).toBe("de");
    });

    test("one odd word does not hand a sentence to a language nobody added", () => {
      for (const text of ["Білд зелений.", "Білд упав.", "Запусти білд", "що по білдам?", "що з білдом?"]) {
        expect([text, identifyLang(text, ["uk", "en"])]).toEqual([text, "uk"]);
      }
      expect(identifyLang("Кездесу ертең сағат онда.", ["uk", "en"])).toBe("kk");
      expect(identifyLang("Менің атым Асан.", ["uk", "kk"])).toBe("kk");
    });

    test("a text that could be either keeps the conversation's language", () => {
      for (const text of ["Готово.", "Давай.", "Секунду.", "Так.", "Стоп.", "Окей.", "Не знаю.", "Прекрасно.", "Ок.", "Ок", "день", "Файл.", "Так, ок.", "Ок, так.", "Ось файл.", "Ок, де?", "Й так.", "Десь день.", "Привет, как дела?"]) {
        for (const lang of ["uk", "ru"] as const) expect([text, identifyLang(text, [lang])]).toEqual([text, lang]);
      }
      expect(identifyLang("Готово.", ["en", "ru", "uk"])).toBe("ru");
      expect(identifyLang("Готово.", ["en", undefined, "uk"])).toBe("uk");
    });

    test("a conversation in one language never gets the other's voice", () => {
      const uk = ["так, я тут", "Збережено.", "Скасовано.", "Видалено.", "Чудово!", "Ось план на день.", "Рахунок сплачено.", "Перевір пошту.", "Все зроблено, дивись результат.", "Оновлення встановлено."];
      const ru = ["Да, конечно.", "Отлично!", "Все в порядке.", "Спокойной ночи.", "Я добавил напоминание на завтра.", "Добрый вечер.", "Письмо отправлено.", "Обновление установлено."];
      for (const text of uk) expect([text, identifyLang(text, ["uk"])]).toEqual([text, "uk"]);
      for (const text of ru) expect([text, identifyLang(text, ["ru"])]).toEqual([text, "ru"]);
    });
  });
});

test("a whole phrase has three words, also in writing without spaces between them", () => {
  expect(["one two three", "明天天气怎么样", "明日の天気はどうですか", "พรุ่งนี้อากาศเป็นอย่างไร"].map(isWholePhrase)).toEqual([true, true, true, true]);
  expect(["ok then", "так, добре", "你好", "はい", ""].map(isWholePhrase)).toEqual([false, false, false, false, false]);
});
