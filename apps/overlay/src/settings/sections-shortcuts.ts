import { formatAccelerator } from "../hotkeys/accelerator.js";
import { hotkeyName } from "../hotkeys/names.js";
import { attachRecorder, RECORDING_TEXT } from "../hotkeys/recorder.js";
import { withVoiceOn } from "../onboarding/usage.js";
import { shortcutKeys } from "../palette/shortcut-keys.js";
import { button, keycaps } from "../ui/index.js";
import { h, setting } from "./dom.js";
import type { SettingId } from "./index-of-settings.js";
import { DEFAULT_HOTKEYS, type EngineSettings, type HotkeyId } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

const SHORTCUTS: { id: HotkeyId; setting: SettingId; hint: string }[] = [
  { id: "palette", setting: "open-engine", hint: "Opens the window where you type" },
  { id: "voice", setting: "talk-to-engine", hint: "Starts a conversation. Press again to end it" },
];

export { RECORDING_TEXT };

function recorder(id: HotkeyId, name: string, value: string, cb: Callbacks, problem: HTMLElement): HTMLButtonElement {
  const shown = formatAccelerator(value);
  const b = h("button", {
    className: "hotkey",
    attrs: { type: "button", name: `hotkey-${id}`, "data-hotkey": id, "aria-label": `${name}: change shortcut, now ${shown}` },
  }, [keycaps(shortcutKeys(shown))]);
  attachRecorder(b, {
    allowBare: id === "voice",
    onStart: () => { problem.textContent = ""; },
    onInvalid: (reason) => { problem.textContent = reason; },
    onRecorded: (acc) => cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [id]: acc }; }),
  });
  return b;
}

export function shortcutsSection(draft: EngineSettings, ui: UiState, cb: Callbacks): HTMLElement {
  const current = { ...DEFAULT_HOTKEYS, ...draft.hotkeys };
  const cells = SHORTCUTS.map((shortcut) => {
    const name = hotkeyName(shortcut.id, draft.presence.mode);
    const problem = h("span", { className: "hint error", text: ui.hotkeyNotes[shortcut.id] ?? "", attrs: { "data-hotkey-problem": shortcut.id } });
    const other: HotkeyId = shortcut.id === "voice" ? "palette" : "voice";
    const standard = DEFAULT_HOTKEYS[shortcut.id];
    const reset =
      current[shortcut.id] === standard || current[other] === standard
        ? null
        : button(`Reset to ${formatAccelerator(standard)}`, {
            kind: "plain",
            tight: true,
            onClick: () => cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [shortcut.id]: standard }; }),
            attrs: { "data-hotkey-reset": shortcut.id },
          });
    let off: HTMLElement | null = null;
    if (shortcut.id === "voice" && !draft.voice.enabled) {
      const on = button("Turn voice on", { kind: "plain", tight: true, onClick: () => cb.edit((d) => { Object.assign(d, withVoiceOn(d)); }), attrs: { "data-voice-on": shortcut.id } });
      off = h("span", { className: "row", attrs: { "data-hotkey-off": shortcut.id } }, [h("span", { className: "hint", text: "Voice is off." }), on]);
    }
    return setting(shortcut.setting, h("div", { className: "hotkey-cell" }, [
      recorder(shortcut.id, name, current[shortcut.id], cb, problem),
      h("span", { className: "hotkey-name", text: name }),
      h("span", { className: "hint", text: shortcut.hint }),
      off,
      reset,
      problem,
    ]));
  });
  return h("section", { className: "hotkeys", attrs: { "aria-label": "Keyboard shortcuts", "data-section": "shortcuts" } }, [
    h("div", { className: "hotkey-stage" }, cells),
    h("p", { className: "hint", text: "Click a shortcut to record a new one." }),
  ]);
}
