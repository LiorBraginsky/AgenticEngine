import { expect, test } from "bun:test";
import { ANNOUNCE_BUSY } from "../voice/voice-session.js";
import { speakFirstVoice } from "./voice-port.js";

test("while a permission question waits for its spoken yes/no, speak first neither speaks nor counts voice as open", () => {
  const said: string[] = [];
  const hub = { canSpeakFirst: true, announce: (t: string) => (said.push(t), { spoken: true as const }) };
  const approvals = { waiting: true };
  const voice = speakFirstVoice(hub, approvals);
  expect(voice.canSpeakFirst).toBe(false);
  expect(voice.announce("Standup in five minutes.", { polite: true })).toEqual({ spoken: false, reason: ANNOUNCE_BUSY });
  expect(said).toEqual([]);
  approvals.waiting = false;
  expect(voice.canSpeakFirst).toBe(true);
  expect(voice.announce("Standup in five minutes.", { polite: true })).toEqual({ spoken: true });
  expect(said).toEqual(["Standup in five minutes."]);
});
