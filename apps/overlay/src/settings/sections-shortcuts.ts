/**
 * Keyboard shortcuts: the two global hotkeys (palette, quick voice). Click a shortcut, press the
 * new keys; Escape cancels. Saved like any other setting; the app shell re-reads them on save
 * (lib.rs apply_hotkeys), so they work at once, without a restart.
 */
import { acceleratorFromKey, formatAccelerator } from "../hotkeys/accelerator.js";
import { hotkeysFor, parseUsage, USAGE_LABELS } from "../onboarding/usage.js";
import { field, h, section, select } from "./dom.js";
import { DEFAULT_HOTKEYS, DEFAULT_USAGE, USAGE_MODES, type EngineSettings, type HotkeyId } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

const ROWS: { id: HotkeyId; label: string; hint: string }[] = [
  { id: "palette", label: "Open Engine", hint: "Shows the command window." },
  { id: "voice", label: "Talk to Engine", hint: "Starts a voice conversation right away; press again to end it." },
];

export const RECORDING_TEXT = "Press the new shortcut… (Esc to cancel)";

function recorder(id: HotkeyId, value: string, cb: Callbacks, problem: HTMLElement): HTMLButtonElement {
  const b = h("button", {
    className: "secondary hotkey",
    text: formatAccelerator(value),
    attrs: { type: "button", name: `hotkey-${id}`, "data-hotkey": id, "aria-label": `Change shortcut, now ${formatAccelerator(value)}` },
  });
  let recording = false;
  const stop = (): void => {
    recording = false;
    b.classList.remove("recording");
    b.textContent = formatAccelerator(value);
  };
  b.addEventListener("click", () => {
    recording = true;
    problem.textContent = "";
    b.classList.add("recording");
    b.textContent = RECORDING_TEXT;
  });
  b.addEventListener("blur", () => { if (recording) stop(); });
  b.addEventListener("keydown", (e: KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    const r = acceleratorFromKey(e);
    if (r.kind === "pending") return;
    if (r.kind === "cancel") return stop();
    if (r.kind === "invalid") {
      problem.textContent = r.reason;
      return;
    }
    recording = false;
    cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [id]: r.accelerator }; });
  });
  return b;
}

const USAGE_OPTIONS = USAGE_MODES.map((m) => ({ value: m, label: USAGE_LABELS[m] }));

export function shortcutsSection(draft: EngineSettings, ui: UiState, cb: Callbacks): HTMLElement {
  const current = { ...DEFAULT_HOTKEYS, ...draft.hotkeys };
  const usage = draft.usage ?? DEFAULT_USAGE;
  // Voice only, but voice is off or its hotkey is not in use (the shell said why): the shell
  // binds the palette hotkey too (hotkeys.rs palette_wanted + fallback).
  const voiceUnusable = !draft.voice.enabled || ui.hotkeyNotes.voice !== undefined;
  const inUse = usage === "voice" && voiceUnusable ? ["palette", "voice"] : hotkeysFor(usage);
  // Only the mode: voice on/off stays its own switch here (Voice tab), so trying modes and
  // switching back never leaves voice on. With voice off, the shell keeps ⌘⇧Space bound.
  const use = select("usage", USAGE_OPTIONS, usage, (v) => {
    const u = parseUsage(v);
    if (u !== undefined) cb.edit((d) => { d.usage = u; });
  });
  const useField = field("Use", use, "Which shortcuts are on: the command window, voice, or both.");
  const rows = ROWS.map((row) => {
    const problem = h("span", { className: "hint error", attrs: { "data-hotkey-problem": row.id } });
    const note = ui.hotkeyNotes[row.id];
    if (note !== undefined) problem.textContent = note;
    const reset =
      current[row.id] === DEFAULT_HOTKEYS[row.id]
        ? null
        : h("button", { className: "secondary", text: `Reset to ${formatAccelerator(DEFAULT_HOTKEYS[row.id])}`, attrs: { type: "button", "data-hotkey-reset": row.id } });
    reset?.addEventListener("click", () => cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [row.id]: DEFAULT_HOTKEYS[row.id] }; }));
    const off = inUse.includes(row.id)
      ? null
      : h("span", { className: "hint", text: "Not in use with this choice of Use.", attrs: { "data-hotkey-off": row.id } });
    return h("div", { className: "hotkey-row" }, [
      field(row.label, h("span", { className: "row" }, [recorder(row.id, current[row.id], cb, problem), reset]), row.hint),
      off,
      problem,
    ]);
  });
  return section("shortcuts", "Keyboard shortcuts", [useField, ...rows]);
}
