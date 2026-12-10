/**
 * Keyboard shortcuts: the two global hotkeys (palette, quick voice). Click a shortcut, press the
 * new keys; Escape cancels. Saved like any other setting; the app shell re-reads them on save
 * (lib.rs apply_hotkeys), so they work at once, without a restart.
 */
import { acceleratorFromKey, formatAccelerator } from "../hotkeys/accelerator.js";
import { field, h, section } from "./dom.js";
import { DEFAULT_HOTKEYS, type EngineSettings, type HotkeyId } from "./types.js";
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

export function shortcutsSection(draft: EngineSettings, ui: UiState, cb: Callbacks): HTMLElement {
  const current = { ...DEFAULT_HOTKEYS, ...draft.hotkeys };
  const rows = ROWS.map((row) => {
    const problem = h("span", { className: "hint error", attrs: { "data-hotkey-problem": row.id } });
    const note = ui.hotkeyNotes[row.id];
    if (note !== undefined) problem.textContent = note;
    const reset =
      current[row.id] === DEFAULT_HOTKEYS[row.id]
        ? null
        : h("button", { className: "secondary", text: `Reset to ${formatAccelerator(DEFAULT_HOTKEYS[row.id])}`, attrs: { type: "button", "data-hotkey-reset": row.id } });
    reset?.addEventListener("click", () => cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [row.id]: DEFAULT_HOTKEYS[row.id] }; }));
    return h("div", { className: "hotkey-row" }, [
      field(row.label, h("span", { className: "row" }, [recorder(row.id, current[row.id], cb, problem), reset]), row.hint),
      problem,
    ]);
  });
  return section("shortcuts", "Keyboard shortcuts", rows);
}
