import { afterEach, expect, test } from "bun:test";
import { shortcutsSection, RECORDING_TEXT } from "./sections-shortcuts.js";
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

test("click, then press keys: the new shortcut goes into the draft", () => {
  const m = mount(sampleView().settings);
  m.button("voice").click();
  expect(m.button("voice").textContent).toBe(RECORDING_TEXT);
  m.press("voice", { code: "ShiftLeft", shiftKey: true }); // still holding modifiers
  expect(m.edits).toHaveLength(0);
  m.press("voice", { code: "KeyJ", altKey: true, shiftKey: true });
  expect(m.edits.at(-1)?.hotkeys).toEqual({ palette: "CommandOrControl+Shift+Space", voice: "Alt+Shift+J" });
});

test("keys are read even when the click did not focus the button (WebKit on macOS)", () => {
  const m = mount(sampleView().settings);
  m.button("voice").click();
  m.button("voice").blur(); // WebKit never focused it: no blur-driven stop either
  m.button("voice").click();
  document.body.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "PageDown" }));
  expect(m.edits.at(-1)?.hotkeys?.voice).toBe("PageDown");
  // Recording ended: further keys go nowhere.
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
  expect(m.edits.at(-1)?.hotkeys?.voice).toBe("PageUp");
});

test("an older engine without hotkeys shows the defaults; the app's note is shown", () => {
  const s = sampleView().settings;
  delete s.hotkeys;
  const m = mount(s, { voice: "Another app uses ⌥⇧Space." });
  expect(m.button("voice").textContent).toBe("PgUp");
  expect(m.host.querySelector("[data-hotkey-problem=voice]")?.textContent).toBe("Another app uses ⌥⇧Space.");
});

test("'Main way' is Talk or Type; the main shortcut follows it; the pick never switches voice", () => {
  const draft = { ...sampleView().settings, usage: "keyboard" as const };
  draft.voice = { ...draft.voice, enabled: false };
  const m = mount(draft);
  const main = m.host.querySelector<HTMLSelectElement>("select[name=usage]")!;
  expect(main.value).toBe("keyboard");
  expect([...main.options].map((o) => [o.value, o.textContent])).toEqual([["voice", "Talk"], ["keyboard", "Type"]]);
  main.value = "voice";
  main.dispatchEvent(new window.Event("change", { bubbles: true }));
  expect(m.edits.at(-1)?.usage).toBe("voice");
  // The main shortcut opens the main way; the window gets ⌥⇧Space (not PageUp).
  expect(m.edits.at(-1)?.hotkeys).toEqual({ palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" });
  // Voice on/off is its own setting: Talk with voice off leaves it off.
  expect(m.edits.at(-1)?.voice.enabled).toBe(false);
  // Shown again: the tab says the main shortcut does nothing and offers the switch on the Talk row.
  const after = mount(m.edits.at(-1)!);
  expect(after.host.querySelector<HTMLSelectElement>("select[name=usage]")!.value).toBe("voice");
  expect(after.host.querySelector("[data-main-off]")?.textContent).toContain("Voice is off, so your main shortcut does nothing. Turn voice on below or pick Type.");
  expect(after.host.querySelector("[data-hotkey-off=voice] .hint")?.textContent).toBe("Off while voice is off.");
  expect(after.host.querySelector("[data-voice-on=voice]")).not.toBeNull();

  // Talk with voice on: it stays on, and nothing says it is off.
  const on = mount({ ...draft, voice: { ...draft.voice, enabled: true } });
  const onMain = on.host.querySelector<HTMLSelectElement>("select[name=usage]")!;
  onMain.value = "voice";
  onMain.dispatchEvent(new window.Event("change", { bubbles: true }));
  expect(on.edits.at(-1)?.voice.enabled).toBe(true);
  const onAfter = mount(on.edits.at(-1)!);
  expect(onAfter.host.querySelector("[data-main-off]")).toBeNull();
  expect(onAfter.host.querySelector("[data-voice-on]")).toBeNull();

  // Type never changes voice, off or on.
  for (const enabled of [false, true]) {
    const t = mount({ ...draft, usage: "voice", hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" }, voice: { ...draft.voice, enabled } });
    const sel = t.host.querySelector<HTMLSelectElement>("select[name=usage]")!;
    sel.value = "keyboard";
    sel.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(t.edits.at(-1)?.usage).toBe("keyboard");
    expect(t.edits.at(-1)?.voice.enabled).toBe(enabled);
  }

  // Type as the main way never takes the voice shortcut away.
  const kb = mount({ ...draft, voice: { ...draft.voice, enabled: true } });
  expect(kb.host.querySelector("[data-hotkey-off]")).toBeNull();
});

test("an older engine without usage, or the old \"both\", shows Type whether voice is on or off", () => {
  const draft = { ...sampleView().settings };
  delete draft.usage;
  draft.voice = { ...draft.voice, enabled: true };
  const m = mount(draft);
  expect(m.host.querySelector<HTMLSelectElement>("select[name=usage]")!.value).toBe("keyboard");
  expect(m.host.querySelector("[data-hotkey-off]")).toBeNull();
  for (const enabled of [true, false]) {
    const both = mount({ ...draft, usage: "both", voice: { ...draft.voice, enabled } });
    expect(both.host.querySelector<HTMLSelectElement>("select[name=usage]")!.value).toBe("keyboard");
  }
});

test("review: after the Talk swap, no reset puts both shortcuts on one key", () => {
  const draft = { ...sampleView().settings, usage: "voice" as const, hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } };
  const m = mount(draft);
  expect(m.host.querySelector("[data-hotkey-reset=palette]")).toBeNull();
  expect(m.host.querySelector("[data-hotkey-reset=voice]")).not.toBeNull();
});

test("Talk with voice turned off says the main shortcut does nothing", () => {
  const draft = { ...sampleView().settings, usage: "voice" as const, hotkeys: { palette: "Alt+Shift+Space", voice: "CommandOrControl+Shift+Space" } };
  draft.voice = { ...draft.voice, enabled: false };
  const m = mount(draft);
  expect(m.host.querySelector("[data-main-off]")?.textContent).toContain("Voice is off, so your main shortcut does nothing.");
  const on = mount({ ...draft, voice: { ...draft.voice, enabled: true } });
  expect(on.host.querySelector("[data-main-off]")).toBeNull();
});

test("with voice off, the voice shortcut says it is off (the shell does not take PageUp from other apps)", () => {
  const draft = { ...sampleView().settings, usage: "both" as const };
  draft.voice = { ...draft.voice, enabled: false };
  const m = mount(draft);
  expect(m.host.querySelector("[data-hotkey-off=voice] .hint")?.textContent).toBe("Off while voice is off.");
  expect(m.host.querySelector("[data-hotkey-off=palette]")).toBeNull();
});

test("with voice off, the Talk row's button turns voice on; recording a Talk shortcut changes only the shortcut", () => {
  // The Talk row offers the switch right where the shortcut is (it is still the user's choice).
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
  // A new shortcut and voice off are two settings: one does not switch the other.
  expect(r.edits.at(-1)?.voice.enabled).toBe(false);
  // Shown again with the new shortcut: the row still says it is off and offers the switch.
  const after = mount(r.edits.at(-1)!);
  expect(after.button("voice").textContent).toBe("⌘P");
  expect(after.host.querySelector("[data-hotkey-off=voice] .hint")?.textContent).toBe("Off while voice is off.");
  expect(after.host.querySelector("[data-voice-on=voice]")).not.toBeNull();
  // A shortcut for the window says nothing about voice.
  const w = mount(draft);
  w.button("palette").click();
  w.press("palette", { code: "KeyK", altKey: true });
  expect(w.edits.at(-1)?.voice.enabled).toBe(false);
  // Voice on: no offer.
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
