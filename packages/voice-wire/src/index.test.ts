import { describe, expect, test } from "bun:test";
import { parseClientMessage, parseServerMessage } from "./index.js";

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
