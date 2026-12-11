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
  test("declared only while a voice session can speak", () => {
    expect(new EndConversationTool(voice(true)).tools().map((t) => t.name)).toEqual([END_CONVERSATION_TOOL]);
    expect(new EndConversationTool(voice(false)).tools()).toEqual([]);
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

  test("refused after outside text in the turn, with arguments, or with no spoken turn to end", async () => {
    const v = voice();
    const tool = new EndConversationTool(v);
    expect(JSON.parse((await tool.call(END_CONVERSATION_TOOL, {}, turn(true))).content).ok).toBe(false);
    expect(JSON.parse((await tool.call(END_CONVERSATION_TOOL, { now: true }, turn())).content).ok).toBe(false);
    expect(JSON.parse((await tool.call(END_CONVERSATION_TOOL, {}, turn(false, null))).content).ok).toBe(false); // no session id
    expect(v.calls).toEqual([]);
    const none = new EndConversationTool(voice(true, false));
    expect(JSON.parse((await none.call(END_CONVERSATION_TOOL, {}, turn())).content).ok).toBe(false);
  });
});
