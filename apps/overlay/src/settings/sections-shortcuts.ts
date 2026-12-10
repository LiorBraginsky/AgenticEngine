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

/** The one recorder that is listening, if any: starting another stops it (WebKit never blurs it). */
let activeStop: (() => void) | null = null;

function recorder(id: HotkeyId, value: string, cb: Callbacks, problem: HTMLElement): HTMLButtonElement {
  const b = h("button", {
    className: "secondary hotkey",
    text: formatAccelerator(value),
    attrs: { type: "button", name: `hotkey-${id}`, "data-hotkey": id, "aria-label": `Change shortcut, now ${formatAccelerator(value)}` },
  });
  let recording = false;
  // WebKit (the macOS webview) does not focus a button on click, so its own keydown never fires
  // (live test 2026-12-10: "record new hotkey" did nothing). While recording, keys are read on the
  // whole document, in the capture phase, before the window's own shortcuts (⌘1…⌘8) see them.
  const onKey = (e: KeyboardEvent): void => {
    if (!recording) return;
    if (!b.isConnected) return stop(); // the section was re-rendered under us
    e.preventDefault();
    e.stopImmediatePropagation();
    const r = acceleratorFromKey(e, id === "voice");
    if (r.kind === "pending") return;
    if (r.kind === "cancel") return stop();
    if (r.kind === "invalid") {
      problem.textContent = r.reason;
      return;
    }
    stop();
    cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [id]: r.accelerator }; });
  };
  const stop = (): void => {
    recording = false;
    if (activeStop === stop) activeStop = null;
    b.ownerDocument.removeEventListener("keydown", onKey, true);
    b.classList.remove("recording");
    b.textContent = formatAccelerator(value);
  };
  b.addEventListener("click", () => {
    if (recording) return;
    activeStop?.();
    activeStop = stop;
    recording = true;
    problem.textContent = "";
    b.classList.add("recording");
    b.textContent = RECORDING_TEXT;
    b.focus();
    b.ownerDocument.addEventListener("keydown", onKey, true);
  });
  b.addEventListener("blur", () => { if (recording) stop(); });
  return b;
}

const USAGE_OPTIONS = USAGE_MODES.map((m) => ({ value: m, label: USAGE_LABELS[m] }));

export function shortcutsSection(draft: EngineSettings, ui: UiState, cb: Callbacks): HTMLElement {
  const current = { ...DEFAULT_HOTKEYS, ...draft.hotkeys };
  const usage = draft.usage ?? DEFAULT_USAGE;
  // Same rule as the shell (hotkeys.rs plan): the palette hotkey always; the voice hotkey when the
  // mode has it and voice is on.
  const inUse = hotkeysFor(usage).filter((id) => id !== "voice" || draft.voice.enabled);
  // Only the mode: voice on/off stays its own switch here (Voice tab), so trying modes and
  // switching back never leaves voice on. With voice off, the shell keeps ⌘⇧Space bound.
  const use = select("usage", USAGE_OPTIONS, usage, (v) => {
    const u = parseUsage(v);
    if (u !== undefined) cb.edit((d) => { d.usage = u; });
  });
  const useField = field("Use", use, "Whether the voice shortcut is on. The command window shortcut always works.");
  const rows = ROWS.map((row) => {
    const problem = h("span", { className: "hint error", attrs: { "data-hotkey-problem": row.id } });
    const note = ui.hotkeyNotes[row.id];
    if (note !== undefined) problem.textContent = note;
    const reset =
      current[row.id] === DEFAULT_HOTKEYS[row.id]
        ? null
        : h("button", { className: "secondary", text: `Reset to ${formatAccelerator(DEFAULT_HOTKEYS[row.id])}`, attrs: { type: "button", "data-hotkey-reset": row.id } });
    reset?.addEventListener("click", () => cb.edit((d) => { d.hotkeys = { ...DEFAULT_HOTKEYS, ...d.hotkeys, [row.id]: DEFAULT_HOTKEYS[row.id] }; }));
    const offText = !inUse.includes(row.id)
      ? row.id === "voice" && !draft.voice.enabled && usage !== "keyboard"
        ? "Off while voice is off (Voice tab)."
        : "Not in use with this choice of Use."
      : null;
    const off = offText === null ? null : h("span", { className: "hint", text: offText, attrs: { "data-hotkey-off": row.id } });
    return h("div", { className: "hotkey-row" }, [
      field(row.label, h("span", { className: "row" }, [recorder(row.id, current[row.id], cb, problem), reset]), row.hint),
      off,
      problem,
    ]);
  });
  return section("shortcuts", "Keyboard shortcuts", [useField, ...rows]);
}
