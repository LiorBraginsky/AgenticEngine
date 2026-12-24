import { expect, test } from "bun:test";
import { type Ears, Brain, firstTurn, grammar, messages, named, TwoLines } from "./brain.js";

function read(...deltas: string[]) {
  const heard: string[] = [];
  let reply = "";
  const lines = new TwoLines({ onLanguage: (l) => heard.push(l), onHeard: (t) => heard.push(t), onReply: (d) => (reply += d) }, named(["en", "pl"]));
  for (const d of deltas) lines.push(d);
  lines.end();
  return { heard, reply };
}

test("the first line is what was heard, the second names the language and answers", () => {
  expect(read("Good mor", "ning.\nEngl", "ish: Hel", "lo there.")).toEqual({ heard: ["Good morning.", "English"], reply: "Hello there." });
  expect(read("Dzień dobry.\nPolish: Cześć: miło!")).toEqual({ heard: ["Dzień dobry.", "Polish"], reply: "Cześć: miło!" });
});

test("an answer that starts on the first line is still split from what was heard", () => {
  expect(read("Good morning. Engl", "ish: Hello.")).toEqual({ heard: ["Good morning.", "English"], reply: "Hello." });
});

test("the model may answer only in the person's languages, and in the alphabet of what it heard", () => {
  const root = (codes: string[], ears: Ears) => grammar(named(codes), ears).split("\n")[0];
  expect(root(["en", "uk", "pl", "ru"], "sound")).toBe('root ::= latin-heard ("\\n" | " ") ("English: " | "Polish: ") latin | other-heard ("\\n" | " ") ("Ukrainian: " | "Russian: ") other | "-"');
  expect(root(["en"], "text")).toBe('root ::= ("English: ") latin');
});

test("an answer to a Cyrillic phrase cannot open with a Latin sentence", () => {
  const rule = grammar(named(["en", "ru"]), "sound").split("\n").find((line) => line.startsWith("other ::= ")) ?? "";
  const other = new RegExp(`^${rule.slice("other ::= ".length).replace(/([\]*]) (?=\[)/g, "$1")}$`);
  expect(["Кроты живут под землёй.", "42 крота.", "Tell me about the moles. Кроты."].map((s) => other.test(s))).toEqual([true, true, false]);
});

test("a dash means that nothing was said", () => {
  expect(read("-")).toEqual({ heard: [""], reply: "" });
});

test("old turns leave in blocks, so the model server can reuse what it has read", () => {
  expect([5, 12, 13, 18, 19].map(firstTurn)).toEqual([0, 0, 6, 6, 12]);
});

test("each kind of listening sends only what it needs", () => {
  const sent = (ears: Ears) => JSON.stringify(messages(new Int16Array(160), { languages: named(["en"]), history: [{ lang: "English", user: "Hi.", engine: "Hello!" }], ears, draft: "Гуд морнинг" }));
  expect(["sound", "text", "both"].map((e) => [sent(e as Ears).includes("Гуд морнинг"), sent(e as Ears).includes("input_audio")])).toEqual([
    [false, true],
    [true, false],
    [true, true],
  ]);
  expect(sent("sound")).toContain("Hi.\\nEnglish: Hello!");
  expect(sent("text")).not.toContain("Hi.\\nEnglish: Hello!");
});

test("with text alone the whole answer is spoken, because what was heard is already known", () => {
  const got: string[] = [];
  const lines = new TwoLines({ onLanguage: (l) => got.push(l), onHeard: (t) => got.push(`heard ${t}`), onReply: (d) => got.push(`reply ${d}`) }, named(["en"]), "Hi.");
  lines.push("Engl");
  lines.push("ish: Hello.");
  lines.end();
  expect(got).toEqual(["heard Hi.", "English", "reply Hello."]);
});

test("an answer that streams in odd pieces is put together", async () => {
  const body = ["Hey.", "\n", "English: ", "Hi!"].map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(body);
  const fetchFn = (async () =>
    new Response(new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }))) as unknown as typeof fetch;
  const got: string[] = [];
  await new Brain("http://x", fetchFn).answer(new Int16Array(16), { languages: named(["en"]), history: [], ears: "sound", draft: "" }, { onLanguage: () => undefined, onHeard: (t) => got.push(t), onReply: (t) => got.push(t) }, new AbortController().signal);
  expect(got).toEqual(["Hey.", "Hi!"]);
});
