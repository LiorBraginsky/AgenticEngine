import { afterEach, expect, test } from "bun:test";
import { shortcutsSection, RECORDING_TEXT } from "./sections-shortcuts.js";
import { SETTINGS } from "./index-of-settings.js";
import { findSettings } from "./search.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });

function mount(draft: EngineSettings, notes: UiState["hotkeyNotes"] = {}) {
  const ui: UiState = { conn: "connected", saving: false, dirty: false, issues: [], toast: null, keyNotes: {}, hotkeyNotes: notes };
  const edits: EngineSettings[] = [];
  const cb: Callbacks = {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined, storeKey: () => undefined,
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  host.appendChild(shortcutsSection(draft, ui, cb));
  const button = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-hotkey=${id}]`)!;
  const press = (id: string, init: KeyboardEventInit) => button(id).dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  return { edits, button, press, host };
}

test("shows both shortcuts with Mac symbols", () => {
  const m = mount(sampleView().settings);
  expect(m.button("palette").textContent).toBe("⌘⇧Space");
  expect(m.button("voice").textContent).toBe("⌥⇧Space");
});

test("each shortcut has the name it has in the first run and in the search; Voice only has no orb to call", () => {
  const names = (draft: EngineSettings): (string | null)[] => [...mount(draft).host.querySelectorAll(".hotkey-name")].map((n) => n.textContent);
  const { settings } = sampleView();
  expect(names(settings)).toEqual(["Open the palette", "Call the orb"]);
  expect(SETTINGS.filter((s) => s.id === "open-engine" || s.id === "talk-to-engine").map((s) => s.name)).toEqual(["Open the palette", "Call the orb"]);
  host?.remove();
  expect(names({ ...settings, presence: { ...settings.presence, mode: "voice-only" } })).toEqual(["Open the palette", "Talk to me"]);
});

test("the old names still find both shortcuts in the search", () => {
  expect(findSettings("type to engine").map((s) => s.id)).toEqual(["open-engine"]);
  expect(findSettings("talk to engine").map((s) => s.id)).toEqual(["talk-to-engine"]);
});

test("click, then press keys: the new shortcut goes into the draft", () => {
  const m = mount(sampleView().settings);
  m.button("voice").click();
  expect(m.button("voice").textContent).toBe(RECORDING_TEXT);
  m.press("voice", { code: "ShiftLeft", shiftKey: true });
  expect(m.edits).toHaveLength(0);
  m.press("voice", { code: "KeyJ", altKey: true, shiftKey: true });
  expect(m.edits.at(-1)?.hotkeys).toEqual({ palette: "CommandOrControl+Shift+Space", voice: "Alt+Shift+J" });
});

test("keys are read even when the click did not focus the button (WebKit on macOS)", () => {
  const m = mount(sampleView().settings);
  m.button("voice").click();
  m.button("voice").blur();
  m.button("voice").click();
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "PageDown" }));
  expect(m.edits.at(-1)?.hotkeys?.voice).toBe("PageDown");
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "F5" }));
  expect(m.edits).toHaveLength(1);
});

test("clicking a second recorder stops the first: one key changes one shortcut", () => {
  const m = mount(sampleView().settings);
  m.button("palette").click();
  m.button("voice").click();
  expect(m.button("palette").textContent).toBe("⌘⇧Space");
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "KeyJ", altKey: true }));
  expect(m.edits).toHaveLength(1);
  expect(m.edits[0]?.hotkeys).toEqual({ palette: "CommandOrControl+Shift+Space", voice: "Alt+J" });
});

test("a bare PageUp is refused for the palette shortcut (it is bound in every mode)", () => {
  const m = mount(sampleView().settings);
  m.button("palette").click();
  m.press("palette", { code: "PageUp" });
  expect(m.edits).toHaveLength(0);
  expect(m.host.querySelector("[data-hotkey-problem=palette]")?.textContent).toBe("Hold ⌘, ⌃ or ⌥ with the key.");
});

test("a key without ⌘/⌃/⌥ is refused with a reason; Escape cancels", () => {
  const m = mount(sampleView().settings);
  m.button("palette").click();
  m.press("palette", { code: "KeyA", shiftKey: true });
  expect(m.edits).toHaveLength(0);
  expect(m.host.querySelector("[data-hotkey-problem=palette]")?.textContent).toBe("Hold ⌘, ⌃ or ⌥ with the key.");
  m.press("palette", { code: "Escape" });
  expect(m.button("palette").textContent).toBe("⌘⇧Space");
});

test("keys are ignored until the shortcut is clicked", () => {
  const m = mount(sampleView().settings);
  m.press("voice", { code: "KeyJ", altKey: true });
  expect(m.edits).toHaveLength(0);
});

test("a changed shortcut offers a reset to its default", () => {
  const s = sampleView().settings;
  s.hotkeys = { palette: "CommandOrControl+Shift+Space", voice: "Alt+J" };
  const m = mount(s);
  expect(m.host.querySelector("[data-hotkey-reset=palette]")).toBeNull();
  m.host.querySelector<HTMLButtonElement>("[data-hotkey-reset=voice]")!.click();
  expect(m.edits.at(-1)?.hotkeys?.voice).toBe("CommandOrControl+Control+O");
});

test("an older engine without hotkeys shows the defaults; the app's note is shown", () => {
  const s = sampleView().settings;
  delete s.hotkeys;
  const m = mount(s, { voice: "Another app uses ⌥⇧Space." });
  expect(m.button("voice").textContent).toBe("⌘⌃O");
  expect(m.host.querySelector("[data-hotkey-problem=voice]")?.textContent).toBe("Another app uses ⌥⇧Space.");
});

test("the section holds the two shortcuts and nothing else: no pick that would move them", () => {
  for (const usage of ["voice", "keyboard", "both"] as const) {
    const m = mount({ ...sampleView().settings, usage });
    expect([...m.host.querySelectorAll("[data-hotkey]")].map((b) => b.getAttribute("data-hotkey"))).toEqual(["palette", "voice"]);
    expect(m.host.querySelector("select, .dd")).toBeNull();
  }
});

test("review: with shortcuts swapped by an older version, no reset puts both shortcuts on one key", () => {
  const draft = { ...sampleView().settings, usage: "voice" as const, hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } };
  const m = mount(draft);
  expect(m.host.querySelector("[data-hotkey-reset=palette]")).toBeNull();
  expect(m.host.querySelector("[data-hotkey-reset=voice]")).not.toBeNull();
});

test("with voice off, the voice shortcut says so, next to a button for it", () => {
  const draft = { ...sampleView().settings, usage: "both" as const };
  draft.voice = { ...draft.voice, enabled: false };
  const m = mount(draft);
  expect(m.host.querySelector("[data-hotkey-off=voice] .hint")?.textContent).toBe("Voice is off.");
  expect(m.host.querySelector("[data-hotkey-off=palette]")).toBeNull();
});

test("with voice off, the Talk row's button turns voice on; recording a Talk shortcut changes only the shortcut", () => {
  const draft = { ...sampleView().settings, usage: "both" as const };
  draft.voice = { ...draft.voice, enabled: false };
  const m = mount(draft);
  m.host.querySelector<HTMLButtonElement>("[data-voice-on=voice]")!.click();
  expect(m.edits.at(-1)?.voice.enabled).toBe(true);
  expect(m.edits.at(-1)?.hotkeys).toEqual(draft.hotkeys);

  const r = mount(draft);
  r.button("voice").click();
  r.press("voice", { code: "KeyP", metaKey: true });
  expect(r.edits.at(-1)?.hotkeys?.voice).toBe("CommandOrControl+P");
  expect(r.edits.at(-1)?.voice.enabled).toBe(false);
  const after = mount(r.edits.at(-1)!);
  expect(after.button("voice").textContent).toBe("⌘P");
  expect(after.host.querySelector("[data-hotkey-off=voice] .hint")?.textContent).toBe("Voice is off.");
  expect(after.host.querySelector("[data-voice-on=voice]")).not.toBeNull();
  const w = mount(draft);
  w.button("palette").click();
  w.press("palette", { code: "KeyK", altKey: true });
  expect(w.edits.at(-1)?.voice.enabled).toBe(false);
  expect(mount({ ...draft, voice: { ...draft.voice, enabled: true } }).host.querySelector("[data-voice-on]")).toBeNull();
});

test("the palette shortcut is always in use, voice only included (the shell always binds it)", () => {
  const draft = { ...sampleView().settings, usage: "voice" as const };
  draft.voice = { ...draft.voice, enabled: false };
  const m = mount(draft);
  expect(m.host.querySelector("[data-hotkey-off=palette]")).toBeNull();
  const on = mount({ ...draft, voice: { ...draft.voice, enabled: true } });
  expect(on.host.querySelector("[data-hotkey-off=palette]")).toBeNull();
});

test("voice only with the voice hotkey taken: the palette shortcut stays in use", () => {
  const draft = { ...sampleView().settings, usage: "voice" as const };
  draft.voice = { ...draft.voice, enabled: true };
  const m = mount(draft, { voice: "⌥⇧Space is taken by another app" });
  expect(m.host.querySelector("[data-hotkey-off=palette]")).toBeNull();
});
