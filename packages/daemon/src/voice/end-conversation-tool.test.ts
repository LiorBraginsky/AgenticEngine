import { describe, expect, test } from "bun:test";
import type { ModelClient } from "../models/types.js";
import type { EngineToolTurn } from "../providers/engine-tools.js";
import { END_CONVERSATION_TOOL, EndConversationTool } from "./end-conversation-tool.js";

const model = {} as ModelClient; // never called by this tool
const turn = (untrustedSeen = false, clientSessionId: string | null = "c1"): EngineToolTurn => ({
  model,
  untrustedSeen,
  used: new Set(),
  ...(clientSessionId !== null ? { clientSessionId } : {}),
});

function voice(canSpeak = true, ends = true) {
  const v = { canSpeak, calls: [] as string[], endAfterReply: (id: string) => (v.calls.push(id), ends) };
  return v;
}

describe("end_conversation tool", () => {
  test("declared on every turn: typed turns close too (live test 2026-12-12)", () => {
    expect(new EndConversationTool(voice(true)).tools().map((t) => t.name)).toEqual([END_CONVERSATION_TOOL]);
    expect(new EndConversationTool(voice(false)).tools().map((t) => t.name)).toEqual([END_CONVERSATION_TOOL]);
  });

  test("a spoken turn ends voice and does not ask the overlay to close the window", async () => {
    const t = turn();
    await new EndConversationTool(voice()).call(END_CONVERSATION_TOOL, {}, t);
    expect(t.closeWindow).toBeUndefined();
  });

  test("voice is off (a typed turn): the turn asks to close the window", async () => {
    for (const t of [turn(), turn(false, null)]) {
      const r = JSON.parse((await new EndConversationTool(voice(false)).call(END_CONVERSATION_TOOL, {}, t)).content) as { ok: boolean; note: string };
      expect(r.ok).toBe(true);
      expect(r.note).toContain("window closes");
      expect(t.closeWindow).toBe(true);
      expect([...t.used]).toEqual([END_CONVERSATION_TOOL]);
    }
  });

  test("a voice conversation is on but this turn is not its spoken turn: nothing is promised or closed", async () => {
    for (const [v, t] of [
      [voice(true, false), turn()], // typed during voice, or a retracted spoken turn
      [voice(true), turn(false, null)], // no client session id
    ] as const) {
      const r = JSON.parse((await new EndConversationTool(v).call(END_CONVERSATION_TOOL, {}, t)).content) as { ok: boolean; error: string };
      expect(r.ok).toBe(false);
      expect(r.error).toContain("nothing was closed");
      // Live test 2026-12-14: the reply was a long technical refusal. The note asks for one short
      // sentence and names what does close the window.
      expect(r.error).toContain("one short sentence");
      expect(r.error).toContain("Esc closes this window");
      expect(t.closeWindow).toBeUndefined();
      expect(t.used.size).toBe(0);
    }
  });

  test("marks the session once per turn and asks for a short goodbye", async () => {
    const v = voice();
    const tool = new EndConversationTool(v);
    const t = turn();
    const r = JSON.parse((await tool.call(END_CONVERSATION_TOOL, {}, t)).content) as { ok: boolean; note: string };
    expect(r.ok).toBe(true);
    expect(r.note).toContain("goodbye");
    expect(JSON.parse((await tool.call(END_CONVERSATION_TOOL, {}, t)).content).ok).toBe(true);
    expect(v.calls).toEqual(["c1"]); // the brain session of this turn
  });

  test("refused after outside text in the turn or with arguments: nothing ends, nothing closes", async () => {
    const v = voice();
    const tool = new EndConversationTool(v);
    for (const [input, t] of [[{}, turn(true)], [{ now: true }, turn()]] as const) {
      expect(JSON.parse((await tool.call(END_CONVERSATION_TOOL, input, t)).content).ok).toBe(false);
      expect(t.closeWindow).toBeUndefined();
    }
    expect(v.calls).toEqual([]);
  });
});
