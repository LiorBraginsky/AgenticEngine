/**
 * The voice speak-first may use (spec proactivity-speak-first). Never while a spoken yes/no for a
 * Claude Code permission is pending (spec claude-code-voice-approvals): the user's answer to an
 * unasked sentence would be taken as the answer to that question.
 */
import type { AnnounceResult } from "../bridge/claude-code-bridge.js";
import { ANNOUNCE_BUSY, type AnnounceOptions } from "../voice/voice-session.js";
import type { SpeakerPort } from "./service.js";

export function speakFirstVoice(
  hub: { readonly canSpeakFirst: boolean; announce(text: string, opts?: AnnounceOptions): AnnounceResult },
  approvals: { readonly waiting: boolean },
): SpeakerPort {
  return {
    get canSpeakFirst() {
      return hub.canSpeakFirst && !approvals.waiting;
    },
    // Busy, not "voice off": "Say it" then tells the user to try again in a moment.
    announce: (text, opts) => (approvals.waiting ? { spoken: false, reason: ANNOUNCE_BUSY } : hub.announce(text, opts)),
  };
}
