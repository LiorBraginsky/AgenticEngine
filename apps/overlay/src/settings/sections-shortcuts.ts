import { formatAccelerator } from "../hotkeys/accelerator.js";
import { attachRecorder, RECORDING_TEXT } from "../hotkeys/recorder.js";
import { boundHotkeys, withVoiceOn } from "../onboarding/usage.js";
import { field, h, section, setting } from "./dom.js";
import { nameOf, type SettingId } from "./index-of-settings.js";
import { DEFAULT_HOTKEYS, type EngineSettings, type HotkeyId } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

const ROWS: { id: HotkeyId; setting: SettingId; hint: string }[] = [
  { id: "palette", setting: "open-engine", hint: "Shows the command window." },
  { id: "voice", setting: "talk-to-engine", hint: "Starts a voice conversation right away; press again to end it." },
];

export { RECORDING_TEXT };

function recorder(id: HotkeyId, value: string, cb: Callbacks, problem: HTMLElement): HTMLButtonElement {
  const b = h("button", {
    className: "secondary hotkey",
    text: formatAccelerator(value),
    attrs: { type: "button", name: `hotkey-${id}`, "data-hotkey": id, "aria-label": `Change shortcut, now ${formatAccelerator(value)}` },
  });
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
  const inUse = boundHotkeys(draft.voice.enabled);
  const rows = ROWS.map((row) => {
    const problem = h("span", { className: "hint error", attrs: { "data-hotkey-problem": row.id } });
    const note = ui.hotkeyNotes[row.id];
    if (note !== undefined) problem.textContent = note;
    const other: HotkeyId = row.id === "voice" ? "palette" : "voice";
    const reset =
      current[row.id] === DEFAULT_HOTKEYS[row.id] || current[other] === DEFAULT_HOTKEYS[row.id]
        ? null
        : h("button", { className: "secondary", text: `Reset to ${formatAccelerator(DEFAULT_HOTKEYS[row.id])}`, attrs: { type: "button", "data-hotkey-reset": row.id } });
    reset?.addEventListener("click", () => cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [row.id]: DEFAULT_HOTKEYS[row.id] }; }));
    let off: HTMLElement | null = null;
    if (!inUse.includes(row.id)) {
      const on = h("button", { className: "secondary", text: "Turn voice on", attrs: { type: "button", "data-voice-on": row.id } });
      on.addEventListener("click", () => cb.edit((d) => { Object.assign(d, withVoiceOn(d)); }));
      off = h("span", { className: "row", attrs: { "data-hotkey-off": row.id } }, [h("span", { className: "hint", text: "Off while voice is off." }), on]);
    }
    return setting(row.setting, h("div", { className: "hotkey-row" }, [
      field(nameOf(row.setting), h("span", { className: "row" }, [recorder(row.id, current[row.id], cb, problem), reset]), row.hint),
      off,
      problem,
    ]));
  });
  return section("shortcuts", "Keyboard shortcuts", rows);
}
