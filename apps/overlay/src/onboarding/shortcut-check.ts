import { emitTo, listen } from "@tauri-apps/api/event";
import { parseHotkeyProblems, type HotkeyProblems } from "../hotkeys/notes.js";
import { background } from "../lifecycle/background.js";
import { EV_USAGE_CHOSEN, type UsageChoice } from "./usage.js";

const EV_ASK = "onboarding-shortcuts-ask";
const EV_ANSWER = "onboarding-shortcuts";

export type ConfirmedPicks = Pick<UsageChoice, "voiceOn" | "voice" | "hotkeys">;

export interface ShortcutWatch {
  ask(confirmed: ConfirmedPicks): void;
  stop(): void;
}

export function watchShortcuts(onAnswer: (problems: HotkeyProblems) => void): ShortcutWatch {
  let stopped = false;
  const listening = listen<unknown>(EV_ANSWER, (event) => { if (!stopped) onAnswer(parseHotkeyProblems(event.payload)); });
  const ask = async (confirmed: ConfirmedPicks): Promise<void> => {
    await listening;
    if (stopped) return;
    if (confirmed.hotkeys !== undefined) await emitTo("main", EV_USAGE_CHOSEN, confirmed);
    await emitTo("main", EV_ASK);
  };
  return {
    ask: (confirmed) => background(ask(confirmed), "onboarding/shortcut-check"),
    stop() {
      stopped = true;
      background(listening.then((off) => off()), "onboarding/shortcut-check");
    },
  };
}

export function answerShortcutChecks(apply: () => Promise<unknown>): void {
  background(listen<unknown>(EV_ASK, () => {
    background(apply().then((status) => emitTo("widget", EV_ANSWER, status)), "onboarding/shortcut-check");
  }), "onboarding/shortcut-check");
}
