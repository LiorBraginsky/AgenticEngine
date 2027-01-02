import { z } from "zod";

const maxUnits = (max: number) => (ctx: z.core.ParsePayload<string>): void => {
  if (ctx.value.length > max) {
    ctx.issues.push({ code: "too_big", origin: "string", maximum: max, inclusive: true, input: ctx.value, continue: true });
  }
};

export const MIC_SAMPLE_RATE = 16_000;
export const SPEECH_SAMPLE_RATE = 24_000;
export const VOICE_WS_PATH = "/voice";

const SPOKEN_LANGS = [
  "uk", "en", "ru", "ar", "bg", "bn", "ca", "cs", "da", "de",
  "el", "es", "fi", "fr", "he", "hi", "hr", "hu", "id", "it",
  "ja", "kk", "kn", "ko", "lt", "ms", "nl", "no", "pl", "pt",
  "ro", "sk", "sl", "sv", "ta", "te", "th", "tr", "vi", "zh",
] as const;
export const ReplyLang = z.enum(["auto", ...SPOKEN_LANGS]);
export type ReplyLang = z.infer<typeof ReplyLang>;
export const SpokenLang = z.enum(SPOKEN_LANGS);
export type SpokenLang = z.infer<typeof SpokenLang>;

export const VoiceState = z.enum([
  "idle",
  "loading",
  "listening",
  "hearing",
  "thinking",
  "speaking",
  "error",
]);
export type VoiceState = z.infer<typeof VoiceState>;

export const VoiceStart = z.object({ type: z.literal("voice_start"), reply_lang: ReplyLang });
export const VoiceStop = z.object({ type: z.literal("voice_stop") });
export const Mute = z.object({ type: z.literal("mute"), muted: z.boolean() });
export const Speak = z.object({
  type: z.literal("speak"),
  turn_id: z.string().min(1).check(maxUnits(100)),
  text: z.string().check(maxUnits(20_000)),
});
export const ASKED_TURN = "ask-";
export const TurnLink = z.object({
  type: z.literal("turn_link"),
  turn_id: z.string().min(1).check(maxUnits(100)),
  client_session_id: z.string().min(1).check(maxUnits(100)),
});
export const AnswerSkipped = z.object({ type: z.literal("answer_skipped"), turn_id: z.string().min(1).check(maxUnits(100)) });
export const PlaybackStopped = z.object({ type: z.literal("playback_stopped") });

const Count = z.number().int().min(0).max(86_400_000);
export const PlaybackReport = z.object({
  type: z.literal("playback_report"),
  played_ms: Count,
  gaps: Count,
  gap_ms: Count,
  stalls: Count,
  stall_ms: Count,
  page_late_ms: Count,
  sample_rate: Count,
  mic: z.boolean(),
});
export type PlaybackReport = z.infer<typeof PlaybackReport>;

export const VoiceTarget = z.object({ type: z.literal("voice_target"), target: z.enum(["engine", "claude_code"]) });
export type VoiceTargetName = z.infer<typeof VoiceTarget>["target"];

export const ClientMessage = z.discriminatedUnion("type", [VoiceStart, VoiceStop, Mute, Speak, TurnLink, PlaybackStopped, PlaybackReport, VoiceTarget, AnswerSkipped]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const VoiceStateMsg = z.object({
  type: z.literal("voice_state"),
  state: VoiceState,
  detail: z.string().optional(),
});
export const UserTurn = z.object({
  type: z.literal("user_turn"),
  turn_id: z.string(),
  text: z.string(),
  lang: SpokenLang,
});
export const TurnRetracted = z.object({ type: z.literal("turn_retracted"), turn_id: z.string() });
export const TurnSkipped = z.object({
  type: z.literal("turn_skipped"),
  turn_id: z.string().min(1).check(maxUnits(100)),
  text: z.string().min(1).check(maxUnits(4_000)),
});
export const BargeIn = z.object({ type: z.literal("barge_in") });
export const Duck = z.object({ type: z.literal("duck"), on: z.boolean() });
export const SpeakStarted = z.object({ type: z.literal("speak_started"), turn_id: z.string(), lang: SpokenLang });
export const SpeakDone = z.object({ type: z.literal("speak_done"), turn_id: z.string() });
export const VoiceErrorCode = z.enum(["worker_unavailable", "worker_crashed", "model_load_failed", "stt_failed", "tts_failed"]).or(z.string());
export const VoiceError = z.object({ type: z.literal("voice_error"), code: VoiceErrorCode, message: z.string() });

export const UserPartial = z.object({ type: z.literal("user_partial"), text: z.string().check(maxUnits(4_000)), draft_chars: z.number().int().min(1).max(4_000).optional() });
export const SpeakText = z.object({
  type: z.literal("speak_text"),
  turn_id: z.string(),
  text: z.string().check(maxUnits(4_000)),
});
export const Activity = z.object({
  type: z.literal("activity"),
  turn_id: z.string(),
  label: z.string().check(maxUnits(200)),
});
export const Working = z.object({ type: z.literal("working"), turn_id: z.string(), on: z.boolean() });

export const BridgeTurn = z.object({ type: z.literal("bridge_turn"), turn_id: z.string(), text: z.string().check(maxUnits(4_000)) });
export const BridgeStatus = z.object({
  type: z.literal("bridge_status"),
  target: z.enum(["engine", "claude_code"]),
  connected: z.boolean(),
});

export const VoiceFallback = z.object({ type: z.literal("voice_fallback"), model: z.string().check(maxUnits(100)) });

export const VoiceEnd = z.object({ type: z.literal("voice_end"), reason: z.enum(["user_asked", "silence"]) });

export const ServerMessage = z.discriminatedUnion("type", [
  VoiceEnd,
  BridgeTurn,
  BridgeStatus,
  VoiceStateMsg,
  UserTurn,
  TurnRetracted,
  TurnSkipped,
  BargeIn,
  Duck,
  SpeakStarted,
  SpeakDone,
  VoiceError,
  UserPartial,
  SpeakText,
  Activity,
  Working,
  VoiceFallback,
]);
export type ServerMessage = z.infer<typeof ServerMessage>;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function parseClientMessage(raw: string): ClientMessage | undefined {
  const r = ClientMessage.safeParse(parseJson(raw));
  return r.success ? r.data : undefined;
}

export function parseServerMessage(raw: string): ServerMessage | undefined {
  const r = ServerMessage.safeParse(parseJson(raw));
  return r.success ? r.data : undefined;
}
