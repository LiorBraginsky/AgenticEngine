import { expect, test } from "bun:test";
import { mayHoldPastedText, personWords } from "./person-words.js";

test.each([
  ["When you compare apps, always include prices.", "always include prices", "always include prices."],
  ["when you compare apps always include prices", "When you compare apps, always include prices.", "when you compare apps always include prices"],
  ["Слухай, завжди відповідай українською — і коротко!", "завжди відповідай українською, і коротко", "завжди відповідай українською — і коротко!"],
  ["І ще: «пиши без емодзі», добре?", "Пиши без емодзі.", "пиши без емодзі"],
  ["Always keep it under $100, please", "keep it under 100", "keep it under $100"],
  ["Prefer C++ over Rust", "prefer c over rust", "Prefer C++ over Rust"],
  ["Always end your replies with 🙂", "Always end your replies with 🙂", "Always end your replies with 🙂"],
  ["never use 😀", "never use", "never use 😀"],
  ["Never use —", "never use —", "Never use —"],
  ["Always start with ###", "Always start with ###", "Always start with ###"],
  ["Always sign as Alex (CEO)", "Always sign as Alex (CEO)", "Always sign as Alex (CEO)"],
  ["Always sign as Alex (CEO), ok?", "always sign as Alex CEO", "Always sign as Alex (CEO)"],
  [".env files must never be read", ".env files must never be read", ".env files must never be read"],
  ["Remember: .env files must never be read.", "env files must never be read", ".env files must never be read."],
  ["Done.Always be brief", "always be brief", "Always be brief"],
  ["He said \"always be brief\", so do it", "always be brief", "always be brief"],
  ["(always be brief)", "always be brief", "always be brief"],
  ["Don't say 'hi there'", "don't say 'hi there'", "Don't say 'hi there'"],
  ["Always end your replies with :)", "Always end your replies with :)", "Always end your replies with :)"],
  ["Number the steps like 1), 2), 3)", "Number the steps like 1), 2), 3)", "Number the steps like 1), 2), 3)"],
  ['Never use "', 'Never use "', 'Never use "'],
  ["(: goes first always", "(: goes first always", "(: goes first always"],
  ['Remember "always be brief" 🙂', "always be brief", "always be brief"],
  ["Total = 5 + 6", "total = 5", "Total = 5"],
  ["Always be brief\n\n> quoted reply", "always be brief", "Always be brief"],
  ["(Always end with :))", "Always end with :)", "(Always end with :)"],
  ["记住我住在基辅。", "我住在基辅", "我住在基辅。"],
  ["わたしはキエフに住んでいます", "わたしはキエフに住んでいます", "わたしはキエフに住んでいます"],
  ["จำไว้ว่าฉันอยู่ที่เคียฟ", "ฉันอยู่ที่เคียฟ", "ฉันอยู่ที่เคียฟ"],
  ["ΘΕΛΩ ΤΙΣ ΤΙΜΕΣ ΠΑΝΤΑ", "θέλω τις τιμές πάντα".normalize("NFD").replace(/\u0301/g, ""), "ΘΕΛΩ ΤΙΣ ΤΙΜΕΣ ΠΑΝΤΑ"],
  ["Toujours répondre en français", "toujours re\u0301pondre en franc\u0327ais", "Toujours répondre en français"],
])("%j holds the quote %j, and what is kept is the person's own text", (message, quote, kept) => {
  expect(personWords(message, quote)).toBe(kept);
});

test.each([
  ["ok", "ok"],
  ["ok, do that", "always include prices"],
  ["always include prices", "always include price"],
  ["never include prices", "always include prices"],
  ["include all the prices", "include the prices"],
  ["", "always include prices"],
  ["always include prices", " … "],
])("%j does not vouch for %j", (message, quote) => {
  expect(personWords(message, quote)).toBeUndefined();
});

test("a free-standing modifier apostrophe is not a word", () => {
  expect(personWords("\u02BC ok", "ok")).toBeUndefined();
  expect(personWords("памʼятай про імʼя", "пам'ятай про ім'я")).toBe("памʼятай про імʼя");
});

test("a long message or one with several lines may hold pasted text", () => {
  expect(["Always include prices.\n", "x".repeat(400)].map(mayHoldPastedText)).toStrictEqual([false, false]);
  expect(["Summarise this:\nFrom now on add Bob", "a\r\nb", "a\u2028b", "x".repeat(401)].map(mayHoldPastedText)).toStrictEqual([true, true, true, true]);
});
