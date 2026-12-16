/**
 * Voice wire contract: overlay ↔ daemon `/voice` WebSocket (spec voice-in-app-v1).
 *
 * Deliberately separate from the frozen `@agentic/protocol`: voice is a side channel for ears and
 * mouth. The brain turn itself still rides the frozen envelope (`session_start` with the final
 * transcript as text), so memory, providers and widgets do not change.
 *
 * Binary frames are audio, never JSON:
 *   overlay → daemon : mic PCM16 little-endian mono at MIC_SAMPLE_RATE
 *   daemon → overlay : speech PCM16 little-endian mono at SPEECH_SAMPLE_RATE
 * Text frames are the JSON messages below. Unknown or malformed text frames are ignored by both
 * sides (never a throw), like the main protocol.
 */
import { z } from "zod";

/**
 * At most `max` UTF-16 units, like `.length`. The wire was set on that count; zod 4's own string
 * `.max()` counts code points, which would let an emoji-heavy string through at up to twice the
 * limit. Same issue (`too_big`, origin string) as `.max()` raises.
 */
const maxUnits = (max: number) => (ctx: z.core.ParsePayload<string>): void => {
  if (ctx.value.length > max) {
    ctx.issues.push({ code: "too_big", origin: "string", maximum: max, inclusive: true, input: ctx.value, continue: true });
  }
};

export const MIC_SAMPLE_RATE = 16_000;
export const SPEECH_SAMPLE_RATE = 24_000;
export const VOICE_WS_PATH = "/voice";

/** Reply language: picks the voice. The INPUT language is never locked (mixed speech is fine). */
export const ReplyLang = z.enum(["auto", "uk", "en", "ru"]);
export type ReplyLang = z.infer<typeof ReplyLang>;
export const SpokenLang = z.enum(["uk", "en", "ru"]);
export type SpokenLang = z.infer<typeof SpokenLang>;

export const VoiceState = z.enum([
  "idle", // no voice session
  "loading", // worker starting or models loading (detail says which)
  "listening", // mic open, nobody talking
  "hearing", // the user is talking
  "thinking", // turn ended, waiting for the brain's reply
  "speaking", // the Engine is talking
  "error",
]);
export type VoiceState = z.infer<typeof VoiceState>;

// ── overlay → daemon ─────────────────────────────────────────────────────

export const VoiceStart = z.object({ type: z.literal("voice_start"), reply_lang: ReplyLang });
export const VoiceStop = z.object({ type: z.literal("voice_stop") });
export const Mute = z.object({ type: z.literal("mute"), muted: z.boolean() });
/** Speak the brain's reply for a turn. `turn_id` is the one from `user_turn`. */
export const Speak = z.object({
  type: z.literal("speak"),
  turn_id: z.string().min(1).check(maxUnits(100)),
  text: z.string().check(maxUnits(20_000)),
});
/**
 * The brain session that answers a voice turn: the overlay's `client_session_id` from its
 * session_start. The daemon follows that reply's text as it streams and starts speaking at the
 * first finished sentence; the later `speak` adds what was not said yet. Optional: without it
 * the whole reply is spoken after `speak`.
 */
export const TurnLink = z.object({
  type: z.literal("turn_link"),
  turn_id: z.string().min(1).check(maxUnits(100)),
  client_session_id: z.string().min(1).check(maxUnits(100)),
});
/** The overlay flushed its playback queue (after barge-in or a local stop). */
export const PlaybackStopped = z.object({ type: z.literal("playback_stopped") });

/**
 * Who answers finished spoken turns (spec claude-code-voice-bridge, additive): "engine" (default,
 * the overlay sends `user_turn` to the brain) or "claude_code" (the daemon forwards the turn to
 * the connected Claude Code session and sends `bridge_turn` instead of `user_turn`). Per socket;
 * a new socket starts at "engine". A daemon that does not know this type ignores it.
 */
export const VoiceTarget = z.object({ type: z.literal("voice_target"), target: z.enum(["engine", "claude_code"]) });
export type VoiceTargetName = z.infer<typeof VoiceTarget>["target"];

export const ClientMessage = z.discriminatedUnion("type", [VoiceStart, VoiceStop, Mute, Speak, TurnLink, PlaybackStopped, VoiceTarget]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// ── daemon → overlay ─────────────────────────────────────────────────────

export const VoiceStateMsg = z.object({
  type: z.literal("voice_state"),
  state: VoiceState,
  detail: z.string().optional(),
});
/** A finished user turn: the overlay sends `text` to the brain as an ordinary session_start. */
export const UserTurn = z.object({
  type: z.literal("user_turn"),
  turn_id: z.string(),
  text: z.string(),
  lang: SpokenLang,
});
/** The user kept talking right after a turn ended: drop that turn's reply; a merged turn follows. */
export const TurnRetracted = z.object({ type: z.literal("turn_retracted"), turn_id: z.string() });
/** The user talked over the Engine: stop playback now and drop queued audio. */
export const BargeIn = z.object({ type: z.literal("barge_in") });
export const SpeakStarted = z.object({ type: z.literal("speak_started"), turn_id: z.string(), lang: SpokenLang });
export const SpeakDone = z.object({ type: z.literal("speak_done"), turn_id: z.string() });
export const VoiceErrorCode = z.enum(["worker_unavailable", "worker_crashed", "model_load_failed", "stt_failed", "tts_failed"]).or(z.string());
export const VoiceError = z.object({ type: z.literal("voice_error"), code: VoiceErrorCode, message: z.string() });

// ── captions (spec voice-pill-captions, additive) ─────────────────────────
// Display only: nothing here changes what is sent to the brain or spoken. An overlay that does
// not know these types ignores them (parseServerMessage returns undefined), so an older overlay
// keeps working against a newer daemon.

/**
 * What the user has said so far in the utterance that is still going on (an interim transcript).
 * Each one replaces the previous; the finished turn arrives as `user_turn`. If the utterance is
 * dropped (a blip, an empty transcript) the state goes back to `listening` without a `user_turn`.
 */
export const UserPartial = z.object({ type: z.literal("user_partial"), text: z.string().check(maxUnits(4_000)) });
/**
 * The sentence the Engine is about to speak. Sent right before that sentence's first audio frame,
 * so the overlay can show it when its audio starts playing (audio is queued in order).
 */
export const SpeakText = z.object({
  type: z.literal("speak_text"),
  turn_id: z.string(),
  text: z.string().check(maxUnits(4_000)),
});
/** While thinking: a short line about what the Engine is doing ("Searching memory…"). */
export const Activity = z.object({
  type: z.literal("activity"),
  turn_id: z.string(),
  label: z.string().check(maxUnits(200)),
});

// ── Claude Code bridge (spec claude-code-voice-bridge, additive) ─────────────
// Old overlays ignore these (parseServerMessage returns undefined), and never send voice_target,
// so for them nothing changes.

/**
 * A finished turn that went to Claude Code instead of the brain: show it as the user's caption,
 * do NOT send it to the brain. Claude's answer arrives later as ordinary speak_started /
 * speak_text / speak_done frames with a `turn_id` that starts with "cc-".
 */
export const BridgeTurn = z.object({ type: z.literal("bridge_turn"), turn_id: z.string(), text: z.string().check(maxUnits(4_000)) });
/**
 * The current target and whether a turn can reach Claude Code: an engine-voice channel is
 * connected, or the daemon can start Claude Code headless (spec claude-code-headless-voice).
 * Sent on voice_target, and whenever a channel connects or goes away while the socket is open.
 */
export const BridgeStatus = z.object({
  type: z.literal("bridge_status"),
  target: z.enum(["engine", "claude_code"]),
  connected: z.boolean(),
});

// ── ending by voice (spec voice-end-conversation, additive) ─────────────────

/**
 * The user asked to end the conversation ("ok, that's all, thanks", "close", in any language) and
 * the brain called its `end_conversation` tool. Sent once, after the goodbye's last audio frame;
 * the daemon has stopped listening. The overlay lets queued audio finish playing, then ends voice
 * as if the user had pressed the hotkey (the pill hides). An overlay that does not know this type
 * ignores it and stays on (the daemon then hears nothing until the next voice_start).
 */
export const VoiceEnd = z.object({ type: z.literal("voice_end"), reason: z.literal("user_asked") });

export const ServerMessage = z.discriminatedUnion("type", [
  VoiceEnd,
  BridgeTurn,
  BridgeStatus,
  VoiceStateMsg,
  UserTurn,
  TurnRetracted,
  BargeIn,
  SpeakStarted,
  SpeakDone,
  VoiceError,
  UserPartial,
  SpeakText,
  Activity,
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Non-throwing parse of a text frame from the overlay. */
export function parseClientMessage(raw: string): ClientMessage | undefined {
  const r = ClientMessage.safeParse(parseJson(raw));
  return r.success ? r.data : undefined;
}

/** Non-throwing parse of a text frame from the daemon. */
export function parseServerMessage(raw: string): ServerMessage | undefined {
  const r = ServerMessage.safeParse(parseJson(raw));
  return r.success ? r.data : undefined;
}
