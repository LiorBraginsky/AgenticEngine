import { expect, test } from "bun:test";
import { Brain, firstTurn, messages, TwoLines } from "./brain.js";

function read(...deltas: string[]) {
  const heard: string[] = [];
  let reply = "";
  const lines = new TwoLines({ onHeard: (t) => heard.push(t), onReply: (d) => (reply += d) });
  for (const d of deltas) lines.push(d);
  lines.end();
  return { heard, reply };
}

test("the first line is what was heard, the rest is the answer", () => {
  expect(read("Good mor", "ning.\nHel", "lo there.")).toEqual({ heard: ["Good morning."], reply: "Hello there." });
  expect(read("\nLine 1: Dzień dobry.\n\nCześć!")).toEqual({ heard: ["Dzień dobry."], reply: "Cześć!" });
});

test("a dash means that nothing was said", () => {
  expect(read("-")).toEqual({ heard: [""], reply: "" });
});

test("old turns leave in blocks, so the model server can reuse what it has read", () => {
  expect([5, 12, 13, 18, 19].map(firstTurn)).toEqual([0, 0, 6, 6, 12]);
});

test("a history of finished turns goes in as text and the new phrase as sound", () => {
  const sent = JSON.stringify(messages(new Int16Array(160), { languages: ["English"], history: [{ user: "Hi.", engine: "Hello!" }] }));
  expect(sent).toContain("Hi.\\nHello!");
  expect(sent.match(/input_audio"/g)?.length).toBe(2);
});

test("an answer that streams in odd pieces is put together", async () => {
  const body = ["Hey.", "\n", "Hi!"].map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(body);
  const fetchFn = (async () =>
    new Response(new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }))) as unknown as typeof fetch;
  const got: string[] = [];
  await new Brain("http://x", fetchFn).answer(new Int16Array(16), { languages: ["English"], history: [] }, { onHeard: (t) => got.push(t), onReply: (t) => got.push(t) }, new AbortController().signal);
  expect(got).toEqual(["Hey.", "Hi!"]);
});
