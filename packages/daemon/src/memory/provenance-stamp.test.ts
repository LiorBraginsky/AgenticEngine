/**
 * Unit tests for stampProvenance helper (T2.3a).
 *
 * TDD: these tests are written FIRST — before the implementation exists.
 *
 * A. stampProvenance on a show_text tool_call:
 *    - appends the provenance line to the content
 *    - original content is preserved (prefix unchanged)
 *    - parseEnvelope(stamped) still returns kind:"ok"
 *
 * B. stampProvenance on a non-show_text envelope (e.g. session_ack):
 *    - returns the same reference unchanged
 */

import { test, expect } from "bun:test";
import { parseEnvelope, type Envelope } from "@agentic/protocol";
import { provenanceLine, replyUsesMemory, stampIfMemoryUsed, stampProvenance, stripProvenance } from "./provenance-stamp.js";

// ─── A. show_text tool_call ────────────────────────────────────────────────

const showTextEnv: Envelope = {
  type: "tool_call",
  session_id: "s-1",
  call_id: "c-1",
  payload: {
    tool: "show_text",
    args: {
      text: {
        primitive: "text",
        content: "Hello, world! This is the LLM reply.",
      },
    },
  },
};

test("stampProvenance: show_text → appends provenance line to content", () => {
  const stamped = stampProvenance(showTextEnv);
  expect(stamped.type).toBe("tool_call");
  if (stamped.type !== "tool_call") return;
  expect(stamped.payload.tool).toBe("show_text");
  if (stamped.payload.tool !== "show_text") return;
  const content = stamped.payload.args.text.content;
  expect(content).toContain("\n\n— this reply used remembered context · view it in the menu bar → Open Memory…");
});

test("stampProvenance: show_text → original content is preserved as prefix", () => {
  const stamped = stampProvenance(showTextEnv);
  if (stamped.type !== "tool_call") return;
  if (stamped.payload.tool !== "show_text") return;
  const content = stamped.payload.args.text.content;
  expect(content.startsWith("Hello, world! This is the LLM reply.")).toBe(true);
});

test("stampProvenance: stamped show_text passes parseEnvelope validation", () => {
  const stamped = stampProvenance(showTextEnv);
  const result = parseEnvelope(stamped);
  expect(result.kind).toBe("ok");
});

test("stampProvenance: original envelope is not mutated (returns a copy)", () => {
  const originalContent = "Hello, world! This is the LLM reply.";
  const stamped = stampProvenance(showTextEnv);
  // original must be unchanged
  if (showTextEnv.type !== "tool_call") return;
  if (showTextEnv.payload.tool !== "show_text") return;
  expect(showTextEnv.payload.args.text.content).toBe(originalContent);
  // stamped must differ
  expect(stamped).not.toBe(showTextEnv);
});

// ─── B. Non-show_text envelopes returned as-is ───────────────────────────

const sessionAckEnv: Envelope = {
  type: "session_ack",
  session_id: "s-1",
};

test("stampProvenance: session_ack returned as same reference (unchanged)", () => {
  const result = stampProvenance(sessionAckEnv);
  expect(result).toBe(sessionAckEnv);
});

const sessionEndEnv: Envelope = {
  type: "session_end",
  session_id: "s-1",
  reason: "completed",
};

test("stampProvenance: session_end returned as same reference (unchanged)", () => {
  const result = stampProvenance(sessionEndEnv);
  expect(result).toBe(sessionEndEnv);
});

const showColorPickerEnv: Envelope = {
  type: "tool_call",
  session_id: "s-1",
  call_id: "c-2",
  payload: {
    tool: "show_color_picker",
    args: {
      picker: {
        primitive: "color-picker",
        question: "Pick a color",
        palette: [{ label: "Red", hex: "#FF0000" }],
      },
    },
  },
};

test("stampProvenance: show_color_picker tool_call returned as same reference (unchanged)", () => {
  const result = stampProvenance(showColorPickerEnv);
  expect(result).toBe(showColorPickerEnv);
});

// ─── C. The line shows only when the reply draws on a remembered fact ──────

const FACTS = ["Користувач любить зелений чай", "Користувач працює в Києві"];
const uses = (reply: string, facts: string[], ...conversation: string[]): boolean => replyUsesMemory(reply, { facts, conversation });

test("replyUsesMemory: the reply shares two words with a fact, one of them new to the conversation", () => {
  expect(uses("Ти любиш зелений чай.", FACTS, "який чай я люблю?")).toBe(true);
  expect(uses("You like green tea.", ["User likes green tea"], "what tea do I like?")).toBe(true);
  expect(uses("Your name is Lior.", ["User's name is Lior"], "what is my name?")).toBe(true);
  expect(uses("You live in Kyiv.", ["User lives in Kyiv"], "where do I live?")).toBe(true);
  expect(uses("Тебе звати Ліор.", ["Користувача звати Ліор"], "як мене звати?")).toBe(true);
});

test("replyUsesMemory: small talk and one chance word are not memory use", () => {
  expect(uses("У мене все добре, дякую. А в тебе як справи?", FACTS, "як твої справи?")).toBe(false);
  expect(uses("It works fine.", ["The user works in Kyiv"], "is the build ok?")).toBe(false);
  expect(uses("The answer is 42.", ["User prefers concise answers"], "what is six times seven?")).toBe(false);
  expect(uses("The computer is restarting.", ["User works at a company called Acme"], "what is happening?")).toBe(false);
  expect(uses("Користувачі можуть натиснути кнопку.", FACTS, "як це працює для людей?")).toBe(false);
});

test("replyUsesMemory: repeating what was said in this conversation is not memory use", () => {
  expect(uses("Ти п'єш зелений чай.", FACTS, "я зараз п'ю зелений чай", "Смачного!", "що я п'ю?")).toBe(false);
});

test("replyUsesMemory: quiet when unsure — a one-word answer or a short name gets no line (known limit)", () => {
  expect(uses("Your dog is Rex.", ["User has a dog named Rex"], "what is my dog's name?")).toBe(false);
  expect(uses("Anything.", [])).toBe(false);
});

test("stampIfMemoryUsed: stamps a show_text that used memory, leaves the rest alone", () => {
  const use = { facts: ["Paris is the capital of France."], conversation: ["hi"] };
  const env = (content: string): Envelope => ({ ...showTextEnv, payload: { tool: "show_text", args: { text: { primitive: "text", content } } } });
  const used = stampIfMemoryUsed(env("The capital is Paris."), use);
  expect(used.type === "tool_call" && used.payload.tool === "show_text" && used.payload.args.text.content).toBe(`The capital is Paris.${provenanceLine()}`);
  const small = env("Hello!");
  expect(stampIfMemoryUsed(small, use)).toBe(small);
  expect(stampIfMemoryUsed(small, undefined)).toBe(small);
  expect(stampIfMemoryUsed(sessionAckEnv, use)).toBe(sessionAckEnv);
});

test("stripProvenance: removes the line, keeps the reply", () => {
  expect(stripProvenance(`Reply.${provenanceLine()}`)).toBe("Reply.");
  expect(stripProvenance("Reply.")).toBe("Reply.");
});
