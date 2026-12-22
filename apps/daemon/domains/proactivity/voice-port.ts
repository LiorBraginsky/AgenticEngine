import { ANNOUNCE_BUSY, type AnnounceOptions, type AnnounceResult } from "../voice/index.js";
import type { SpeakerPort } from "./service.js";

export function speakFirstVoice(
  hub: { readonly canSpeakFirst: boolean; announce(text: string, opts?: AnnounceOptions): AnnounceResult },
  approvals: { readonly waiting: boolean },
): SpeakerPort {
  return {
    get canSpeakFirst() {
      return hub.canSpeakFirst && !approvals.waiting;
    },
    announce: (text, opts) => (approvals.waiting ? { spoken: false, reason: ANNOUNCE_BUSY } : hub.announce(text, opts)),
  };
}
