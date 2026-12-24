import { expect, test } from "bun:test";
import { type Ears, Brain, firstTurn, grammar, messages, TwoLines } from "./brain.js";

function read(...deltas: string[]) {
  const heard: string[] = [];
  let reply = "";
  const lines = new TwoLines({ onHeard: (t, l) => heard.push(l ? `${l}|${t}` : t), onReply: (d) => (reply += d) });
  for (const d of deltas) lines.push(d);
  lines.end();
  return { heard, reply };
}

test("the first line is what was heard and in which language, the second is the answer", () => {
  expect(read("Eng", "lish: Good mor", "ning.\nEngl", "ish: Hel", "lo there.")).toEqual({ heard: ["English|Good morning."], reply: "Hello there." });
  expect(read("Polish: Dzień dobry.\nPolish: Cześć: miło!")).toEqual({ heard: ["Polish|Dzień dobry."], reply: "Cześć: miło!" });
});

test("the model may only name one of the person's languages, and the same one twice", () => {
  expect(grammar(["English", "Polish"], "sound").split("\n")[0]).toBe('root ::= "English: " line "\\nEnglish: " line | "Polish: " line "\\nPolish: " line | "-"');
  expect(grammar(["English"], "text").split("\n")[0]).toBe('root ::= "English: " line');
});

test("a dash means that nothing was said", () => {
  expect(read("-")).toEqual({ heard: [""], reply: "" });
});

test("old turns leave in blocks, so the model server can reuse what it has read", () => {
  expect([5, 12, 13, 18, 19].map(firstTurn)).toEqual([0, 0, 6, 6, 12]);
});

test("each kind of listening sends only what it needs", () => {
  const sent = (ears: Ears) => JSON.stringify(messages(new Int16Array(160), { languages: ["English"], history: [{ lang: "English", user: "Hi.", engine: "Hello!" }], ears, draft: "Гуд морнинг" }));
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
  const lines = new TwoLines({ onHeard: (t, l) => got.push(`heard ${t} in ${l}`), onReply: (d) => got.push(`reply ${d}`) }, "Hi.");
  lines.push("Engl");
  lines.push("ish: Hello.");
  lines.end();
  expect(got).toEqual(["heard Hi. in English", "reply Hello."]);
});

test("an answer that streams in odd pieces is put together", async () => {
  const body = ["English: Hey.", "\n", "English: ", "Hi!"].map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(body);
  const fetchFn = (async () =>
    new Response(new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }))) as unknown as typeof fetch;
  const got: string[] = [];
  await new Brain("http://x", fetchFn).answer(new Int16Array(16), { languages: ["English"], history: [], ears: "sound", draft: "" }, { onHeard: (t) => got.push(t), onReply: (t) => got.push(t) }, new AbortController().signal);
  expect(got).toEqual(["Hey.", "Hi!"]);
});
