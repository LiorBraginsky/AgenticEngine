import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  BargeIn,
  parseClientMessage,
  parseServerMessage,
  SpeakDone,
  SpeakStarted,
  TurnRetracted,
  UserTurn,
  VoiceError,
  VoiceStateMsg,
} from "./index.js";

describe("voice wire", () => {
  test("parses known client messages", () => {
    expect(parseClientMessage(JSON.stringify({ type: "voice_start", reply_lang: "uk" }))).toEqual({
      type: "voice_start",
      reply_lang: "uk",
    });
    expect(parseClientMessage(JSON.stringify({ type: "speak", turn_id: "t1", text: "Привіт" }))?.type).toBe("speak");
  });

  test("ignores unknown, malformed and invalid frames without throwing", () => {
    expect(parseClientMessage("not json")).toBeUndefined();
    expect(parseClientMessage(JSON.stringify({ type: "rm_rf" }))).toBeUndefined();
    expect(parseClientMessage(JSON.stringify({ type: "voice_start", reply_lang: "de" }))).toBeUndefined();
    expect(parseClientMessage(JSON.stringify({ type: "speak", turn_id: "", text: "x" }))).toBeUndefined();
  });

  test("parses server messages and keeps unknown error codes", () => {
    expect(parseServerMessage(JSON.stringify({ type: "user_turn", turn_id: "t", text: "hi", lang: "en" }))?.type).toBe(
      "user_turn",
    );
    expect(parseServerMessage(JSON.stringify({ type: "voice_error", code: "new_code", message: "m" }))?.type).toBe(
      "voice_error",
    );
    expect(parseServerMessage(JSON.stringify({ type: "voice_state", state: "dancing" }))).toBeUndefined();
  });
});

describe("caption messages (additive)", () => {
  // The server union exactly as it was before the caption messages: an overlay built from it must
  // ignore the new frames (no throw, no misparse) and still parse every old frame.
  const OldServerMessage = z.discriminatedUnion("type", [
    VoiceStateMsg,
    UserTurn,
    TurnRetracted,
    BargeIn,
    SpeakStarted,
    SpeakDone,
    VoiceError,
  ]);
  const oldParse = (raw: string) => {
    const r = OldServerMessage.safeParse(JSON.parse(raw));
    return r.success ? r.data : undefined;
  };
  const newFrames = [
    { type: "user_partial", text: "what's on my" },
    { type: "speak_text", turn_id: "t1", text: "Two things." },
    { type: "activity", turn_id: "t1", label: "Searching memory…" },
  ];

  test("the new parser reads them", () => {
    for (const f of newFrames) expect(parseServerMessage(JSON.stringify(f))).toEqual(f as never);
  });

  test("the previous schema ignores them without throwing", () => {
    for (const f of newFrames) expect(() => oldParse(JSON.stringify(f))).not.toThrow();
    for (const f of newFrames) expect(oldParse(JSON.stringify(f))).toBeUndefined();
  });

  test("every old frame still parses the same with the new schema", () => {
    const old = [
      { type: "voice_state", state: "listening" },
      { type: "user_turn", turn_id: "t", text: "hi", lang: "en" },
      { type: "turn_retracted", turn_id: "t" },
      { type: "barge_in" },
      { type: "speak_started", turn_id: "t", lang: "uk" },
      { type: "speak_done", turn_id: "t" },
      { type: "voice_error", code: "tts_failed", message: "m" },
    ];
    for (const f of old) expect(parseServerMessage(JSON.stringify(f))).toEqual(oldParse(JSON.stringify(f)));
  });

  test("oversized caption text is rejected", () => {
    expect(parseServerMessage(JSON.stringify({ type: "user_partial", text: "x".repeat(4_001) }))).toBeUndefined();
  });

  test("voice_end parses; an old parser without it ignores the frame (additive)", () => {
    const frame = JSON.stringify({ type: "voice_end", reason: "user_asked" });
    expect(parseServerMessage(frame)).toEqual({ type: "voice_end", reason: "user_asked" });
    expect(parseServerMessage(JSON.stringify({ type: "voice_end", reason: "other" }))).toBeUndefined();
    // The union before this change: the frame is not one of its members, so it is ignored.
    const Old = z.discriminatedUnion("type", [VoiceStateMsg, UserTurn, TurnRetracted, BargeIn, SpeakStarted, SpeakDone, VoiceError]);
    expect(Old.safeParse(JSON.parse(frame)).success).toBe(false);
  });
});
