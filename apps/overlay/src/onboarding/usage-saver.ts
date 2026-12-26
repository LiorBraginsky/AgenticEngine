import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { noteEvent } from "../lifecycle/note-event.js";
import { loadSettings, requestVoiceDownload, stopVoiceModel, type createSerial, type SettingsApiDeps } from "../settings/api.js";
import { fetchChosen } from "./voice-choice.js";
import { choiceFromPayload, EV_USAGE_CHOSEN, persistUsage, writeEngineUsage } from "./usage.js";
import { answerShortcutChecks } from "./shortcut-check.js";
import { background } from "../lifecycle/background.js";

const warnNotSaved = (): void => {
  console.warn("onboarding: main way, shortcuts and voice models were not saved");
  noteEvent(invoke, "onboarding-picks-not-saved");
};

export function saveChosenUsage(api: SettingsApiDeps, write: ReturnType<typeof createSerial>): () => Promise<unknown> {
  let latest = 0;
  let stored: Promise<unknown> = Promise.resolve();
  background(listen<unknown>(EV_USAGE_CHOSEN, (event) => {
    const choice = choiceFromPayload(event.payload);
    if (choice === undefined) return;
    const generation = ++latest;
    stored = persistUsage(
      {
        write: (c) =>
          write(() => (generation === latest ? writeEngineUsage(api, c) : Promise.resolve("refused" as const))),
        apply: () => { invoke("apply_hotkeys").catch(() => {}); },
        download: (voice) => {
          background((async () => {
            const now = await loadSettings(api);
            if (now.kind !== "ok") return;
            await fetchChosen(now.view.settings.voice, voice, {
              download: (m) => requestVoiceDownload(api, m),
              stop: async (m) => ["ok", "refused"].includes((await stopVoiceModel(api, m)).kind),
              current: () => generation === latest,
            });
          })(), "onboarding/usage-saver");
        },
        wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
      choice,
    ).then(
      (saved) => { if (!saved && generation === latest) warnNotSaved(); },
      () => { if (generation === latest) warnNotSaved(); },
    );
  }), "onboarding/usage-saver");
  answerShortcutChecks(() => stored.then(() => invoke("apply_hotkeys")));
  return () => stored;
}
