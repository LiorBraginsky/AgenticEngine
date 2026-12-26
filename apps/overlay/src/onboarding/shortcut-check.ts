import { emitTo, listen } from "@tauri-apps/api/event";
import { parseHotkeyProblems, type HotkeyProblems } from "../hotkeys/notes.js";
import { background } from "../lifecycle/background.js";
import { EV_USAGE_CHOSEN, type UsageChoice } from "./usage.js";

const EV_ASK = "onboarding-shortcuts-ask";
const EV_ANSWER = "onboarding-shortcuts";

export type ShortcutPicks = Pick<UsageChoice, "usage" | "voiceOff" | "hotkeys">;

export async function checkShortcuts(picks: ShortcutPicks): Promise<HotkeyProblems> {
  const { promise, resolve } = Promise.withResolvers<HotkeyProblems>();
  const stop = await listen<unknown>(EV_ANSWER, (event) => resolve(parseHotkeyProblems(event.payload)));
  try {
    if (picks.hotkeys !== undefined) await emitTo("main", EV_USAGE_CHOSEN, picks);
    await emitTo("main", EV_ASK);
    return await promise;
  } finally {
    stop();
  }
}

export function answerShortcutChecks(apply: () => Promise<unknown>): void {
  background(listen<unknown>(EV_ASK, () => {
    background(apply().then((status) => emitTo("widget", EV_ANSWER, status)), "onboarding/shortcut-check");
  }), "onboarding/shortcut-check");
}
