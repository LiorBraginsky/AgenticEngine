export type CheckState = "clear" | "blocked" | "unknown";

export const SIGNAL_IDS = ["locked", "mic_in_use", "camera_in_use", "screen_shared", "focus", "meeting", "headphones"] as const;
export type SignalId = (typeof SIGNAL_IDS)[number];
export type HostSignals = Record<SignalId, CheckState>;

export const CHECK_IDS = [
  "level",
  "muted_today",
  "silenced",
  "quiet_hours",
  "voice_open",
  "locked",
  "mic_in_use",
  "camera_in_use",
  "screen_shared",
  "focus",
  "meeting",
  "private_audio",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

export const CHECK_LABELS: Record<CheckId, string> = {
  level: "Speak first is allowed",
  muted_today: "Not muted for today",
  silenced: "Not silenced for this trigger",
  quiet_hours: "Outside quiet hours",
  locked: "Mac is unlocked",
  mic_in_use: "No other app uses the microphone (calls)",
  camera_in_use: "Camera is not in use",
  screen_shared: "Screen is not shared or recorded",
  focus: "Focus / Do Not Disturb is off",
  meeting: "No calendar meeting now",
  private_audio: "Headphones on, or this place is marked private",
  voice_open: "Voice is on and quiet (not muted)",
};

export type SpeakLevel = "never" | "once" | "armed";

export interface PolicyInput {
  level: SpeakLevel;
  signals: HostSignals;
  nowMinutes: number;
  quietHours: { start: string; end: string };
  privatePlace: boolean;
  mutedToday: boolean;
  silenced: boolean;
  voiceOpen: boolean;
}

export interface Check {
  id: CheckId;
  state: CheckState;
}

export interface Decision {
  action: "speak" | "card";
  reason: CheckId | "allowed";
  checks: Check[];
}

export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function inQuietHours(nowMinutes: number, q: { start: string; end: string }): boolean {
  const s = minutesOf(q.start);
  const e = minutesOf(q.end);
  if (s === e) return false;
  return s < e ? nowMinutes >= s && nowMinutes < e : nowMinutes >= s || nowMinutes < e;
}

const bool = (blocked: boolean): CheckState => (blocked ? "blocked" : "clear");

export function evaluate(i: PolicyInput): Check[] {
  const s = i.signals;
  const privateAudio: CheckState = s.headphones === "clear" || i.privatePlace ? "clear" : s.headphones === "blocked" ? "blocked" : "unknown";
  const states: Record<CheckId, CheckState> = {
    level: bool(i.level !== "armed"),
    muted_today: bool(i.mutedToday),
    silenced: bool(i.silenced),
    quiet_hours: bool(inQuietHours(i.nowMinutes, i.quietHours)),
    locked: s.locked,
    mic_in_use: s.mic_in_use,
    camera_in_use: s.camera_in_use,
    screen_shared: s.screen_shared,
    focus: s.focus,
    meeting: s.meeting,
    private_audio: privateAudio,
    voice_open: bool(!i.voiceOpen),
  };
  return CHECK_IDS.map((id) => ({ id, state: states[id] }));
}

export function decide(i: PolicyInput): Decision {
  const checks = evaluate(i);
  const first = checks.find((c) => c.state !== "clear");
  return first ? { action: "card", reason: first.id, checks } : { action: "speak", reason: "allowed", checks };
}

export function unknownSignals(): HostSignals {
  return Object.fromEntries(SIGNAL_IDS.map((id) => [id, "unknown"])) as HostSignals;
}
