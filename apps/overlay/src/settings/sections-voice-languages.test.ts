import { afterEach, expect, test } from "bun:test";
import { AUTO_VOICE_NOTE, voiceSection } from "./sections-voice.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

// Lior 2026-12-10: no manual per-language setup. Engine hears which language you speak and answers
// in that language's voice, so the screen shows one fixed row per language with the voice it uses.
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

test("one fixed row per language, each showing the voice that speaks it now; no default picker, no add/remove", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk" } };
  const m = mount(s);
  expect(m.sel("tts-uk")?.value).toBe("holos-uk");
  // A language without its own choice shows the voice that fills in for it.
  expect(m.sel("tts-en")?.value).toBe("zonos3-mini");
  expect(m.sel("tts-ru")?.value).toBe("zonos3-mini");
  expect(m.sel("tts-default")).toBeNull();
  expect(m.sel("tts-add")).toBeNull();
  expect(m.host.querySelector("[data-remove-voice]")).toBeNull();
  expect(m.host.querySelector('[data-note="auto-voice"]')?.textContent).toBe(AUTO_VOICE_NOTE);
});

test("a row lists only voices that speak its language, and picking one sets that language only", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk" } };
  const m = mount(s);
  expect(values(m.sel("tts-uk"))).toEqual(["holos-uk", "zonos3-mini", "macos-say"]);
  m.choose("tts-en", "macos-say");
  expect(m.edits.at(-1)?.voice.tts).toEqual({ default: "zonos3-mini", languages: { uk: "holos-uk", en: "macos-say" } });
});
