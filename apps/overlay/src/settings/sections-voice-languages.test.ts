import { afterEach, expect, test } from "bun:test";
import { ADD_LANGUAGE, voiceLanguagesSection, voiceSection } from "./sections-voice.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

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
  host.append(voiceSection(view, draft, cb), voiceLanguagesSection(view, draft, cb));
  const sel = (name: string) => host!.querySelector<HTMLSelectElement>(`select[name=${name}]`);
  const choose = (name: string, value: string) => {
    sel(name)!.value = value;
    sel(name)!.dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  return { edits, sel, choose, host };
}

const values = (s: HTMLSelectElement | null) => [...(s?.options ?? [])].map((o) => o.value);

test("by default: one voice for every language, no per-language rows, + Add language offers all three", () => {
  const m = mount(sampleView().settings);
  expect(m.sel("tts-default")?.value).toBe("zonos3-mini");
  expect(m.sel("tts-uk")).toBeNull();
  expect(m.sel("tts-add")?.options[0]?.textContent).toBe(ADD_LANGUAGE);
  expect(values(m.sel("tts-add"))).toEqual(["", "uk", "en", "ru"]);
});

test("+ Add language adds an override with a voice made for that language", () => {
  const m = mount(sampleView().settings);
  m.choose("tts-add", "uk");
  expect(m.edits.at(-1)?.voice.tts).toEqual({ default: "zonos3-mini", languages: { uk: "holos-uk" } });
});

test("an override lists only voices that speak its language, can change, and Remove drops it", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk" } };
  const m = mount(s);
  expect(values(m.sel("tts-uk"))).toEqual(["holos-uk", "zonos3-mini", "macos-say"]);
  expect(values(m.sel("tts-add"))).toEqual(["", "en", "ru"]);
  m.choose("tts-uk", "macos-say");
  expect(m.edits.at(-1)?.voice.tts.languages).toEqual({ uk: "macos-say" });
  m.host.querySelector<HTMLButtonElement>("[data-remove-voice=uk]")!.click();
  expect(m.edits.at(-1)?.voice.tts).toEqual({ default: "zonos3-mini", languages: {} });
});
