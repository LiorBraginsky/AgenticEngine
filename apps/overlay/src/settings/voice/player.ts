import type { VoiceSampleQuery, VoiceServiceReason } from "@agentic/contracts";
import { background } from "../../lifecycle/background.js";
import type { SettingsApiDeps } from "../api.js";
import { loadVoiceSample } from "./api.js";

export const REASON_WORDS: Readonly<Record<VoiceServiceReason, string>> = {
  no_key: "This service needs its key first. Connect it below.",
  refused: "The service did not accept the key. Press Change key below and paste a new one.",
  offline: "The service can't be reached. Check your internet.",
  limit: "The limit of your account at this service is used up.",
  not_downloaded: "Download this voice first.",
  unavailable: "This version of Engine can't do this yet.",
  failed: "It did not work. Try again.",
};

const SHORT: Readonly<Record<VoiceServiceReason, string>> = {
  no_key: "Needs a key",
  refused: "Key refused",
  offline: "No connection",
  limit: "Limit used up",
  not_downloaded: "Download first",
  unavailable: "No sample yet",
  failed: "Try again",
};

const RETRY: ReadonlySet<VoiceServiceReason> = new Set(["offline", "failed"]);

export type SampleState = { at: "idle" | "loading" | "playing" } | { at: "problem"; reason: VoiceServiceReason };

export interface Sound {
  play(): Promise<void>;
  pause(): void;
  onended: ((e: Event) => unknown) | null;
}

export interface Player {
  state(query: VoiceSampleQuery): SampleState;
  press(query: VoiceSampleQuery): void;
  stop(): void;
  forget(): void;
}

export interface PlayerDeps {
  api: SettingsApiDeps;
  onChange(): void;
  sound?: (src: string) => Sound;
}

const keyOf = (q: VoiceSampleQuery): string => ("service" in q ? `service ${q.service} ${q.voice}` : `model ${q.model} ${q.voice ?? ""}`);

export function sampleWord(s: SampleState): string {
  switch (s.at) {
    case "idle": return "Listen";
    case "loading": return "Loading…";
    case "playing": return "Stop";
    case "problem": return SHORT[s.reason];
  }
}

export const canPress = (s: SampleState): boolean => s.at !== "loading" && (s.at !== "problem" || RETRY.has(s.reason));

export function createPlayer(deps: PlayerDeps): Player {
  const makeSound = deps.sound ?? ((src: string): Sound => new Audio(src));
  const problems = new Map<string, VoiceServiceReason>();
  let now: { key: string; at: "loading" | "playing"; sound?: Sound } | null = null;

  function stop(): void {
    now?.sound?.pause();
    now = null;
  }

  async function play(query: VoiceSampleQuery): Promise<void> {
    const key = keyOf(query);
    stop();
    problems.delete(key);
    const mine: NonNullable<typeof now> = { key, at: "loading" };
    now = mine;
    deps.onChange();
    const reply = await loadVoiceSample(deps.api, query);
    if (now !== mine) return;
    if (!reply.ok) return fail(key, reply.reason);
    mine.sound = makeSound(`data:${reply.type};base64,${reply.audio}`);
    mine.at = "playing";
    mine.sound.onended = () => {
      if (now !== mine) return;
      now = null;
      deps.onChange();
    };
    deps.onChange();
    try {
      await mine.sound.play();
    } catch {
      if (now === mine) fail(key, "failed");
    }
  }

  function fail(key: string, reason: VoiceServiceReason): void {
    now = null;
    problems.set(key, reason);
    deps.onChange();
  }

  return {
    state(query) {
      const key = keyOf(query);
      if (now?.key === key) return { at: now.at };
      const reason = problems.get(key);
      return reason === undefined ? { at: "idle" } : { at: "problem", reason };
    },
    press(query) {
      const s = this.state(query);
      if (!canPress(s)) return;
      if (s.at === "playing") {
        stop();
        deps.onChange();
      } else background(play(query), "settings/voice/player");
    },
    stop,
    forget: () => problems.clear(),
  };
}
