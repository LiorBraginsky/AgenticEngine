import { afterEach, expect, test } from "bun:test";
import { AUTO_VOICE_NOTE, voiceSection } from "./sections-voice.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

// English is the only language that is there by itself: every other one is a row only once the
// user added it, here or in onboarding.
let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });

function mount(draft: EngineSettings) {
  const view = sampleView();
  const edits: EngineSettings[] = [];
  const cb: Callbacks = {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined, storeKey: () => undefined,
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  host.append(voiceSection(view, draft, cb));
  const sel = (name: string) => host!.querySelector<HTMLSelectElement>(`select[name=${name}]`);
  const choose = (name: string, value: string) => {
    sel(name)!.value = value;
    sel(name)!.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  return { edits, sel, choose, host };
}

const values = (s: HTMLSelectElement | null) => [...(s?.options ?? [])].map((o) => o.value);

const rowsOf = (h: HTMLElement) => [...h.querySelectorAll<HTMLSelectElement>("select[name^=tts-]")].map((x) => x.name);

test("English alone by default: no other language has a row until the user adds it", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "macos-say", languages: { en: "kokoro-en" } };
  const m = mount(s);
  expect(rowsOf(m.host)).toEqual(["tts-en", "tts-add"]);
  expect(m.sel("tts-en")?.value).toBe("kokoro-en");
  // English cannot be removed, and the add list preselects nothing.
  expect(m.host.querySelector("[data-remove-voice]")).toBeNull();
  expect(m.sel("tts-add")?.value).toBe("");
  expect(values(m.sel("tts-add"))).toEqual(["", "ru", "uk"]);
  expect(m.host.querySelector('[data-note="auto-voice"]')?.textContent).toBe(AUTO_VOICE_NOTE);
});

test("adding a language gives it its voice; removing it takes only that language away", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "macos-say", languages: { en: "kokoro-en" } };
  const m = mount(s);
  m.choose("tts-add", "uk");
  expect(m.edits.at(-1)?.voice.tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } });
  // The placeholder changes nothing.
  const before = m.edits.length;
  m.choose("tts-add", "");
  expect(m.edits.length).toBe(before);
  m.host.remove();

  const two = mount(m.edits.at(-1)!);
  expect(rowsOf(two.host)).toEqual(["tts-en", "tts-uk", "tts-add"]);
  expect(values(two.sel("tts-add"))).toEqual(["", "ru"]);
  two.host.querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  expect(two.edits.at(-1)?.voice.tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en" } });
  two.host.remove();

  // English with no voice of its own still has its row, showing the voice that fills in.
  const none = sampleView().settings;
  none.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk", ru: "qwen3-tts-ru" } };
  const all = mount(none);
  expect(rowsOf(all.host)).toEqual(["tts-en", "tts-uk", "tts-ru"]);
  expect(all.sel("tts-en")?.value).toBe("zonos3-mini");
});

test("a row lists only voices that speak its language, and picking one sets that language only", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk" } };
  const m = mount(s);
  expect(values(m.sel("tts-uk"))).toEqual(["holos-uk", "zonos3-mini", "macos-say"]);
  m.choose("tts-en", "macos-say");
  expect(m.edits.at(-1)?.voice.tts).toEqual({ default: "zonos3-mini", languages: { uk: "holos-uk", en: "macos-say" } });
});
