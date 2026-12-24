import { afterEach, expect, test } from "bun:test";
import { AUTO_VOICE_NOTE, voiceSection } from "./sections-voice.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings, VoiceModel } from "./types.js";
import { VOICE_LANGUAGES, VOICE_MODELS } from "@agentic/contracts";
import type { Callbacks } from "./ui-types.js";

let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });

function mount(draft: EngineSettings, voiceModels?: readonly VoiceModel[]) {
  const view = sampleView();
  if (voiceModels) view.catalog.voiceModels = [...voiceModels];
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
  expect(rowsOf(m.host)).toEqual(["tts-add", "tts-en"]);
  expect(m.sel("tts-en")?.value).toBe("kokoro-en");
  expect(m.host.querySelector("[data-remove-voice]")).toBeNull();
  expect(m.sel("tts-add")?.value).toBe("");
  const addable = [...m.sel("tts-add")!.options].slice(1).map((x) => x.text);
  expect(values(m.sel("tts-add")).sort()).toEqual(["", ...VOICE_LANGUAGES.filter((l) => l !== "en")].sort());
  expect(addable[0]).toBe("Arabic · العربية");
  expect(addable).toEqual([...addable].sort());
  expect(m.host.querySelector('[data-note="auto-voice"]')?.textContent).toBe(AUTO_VOICE_NOTE);
});

test("adding a language gives it its voice; removing it takes only that language away", () => {
  const s = sampleView().settings;
  s.voice.tts = { default: "macos-say", languages: { en: "kokoro-en" } };
  const m = mount(s);
  m.choose("tts-add", "uk");
  expect(m.edits.at(-1)?.voice.tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } });
  const before = m.edits.length;
  m.choose("tts-add", "");
  expect(m.edits.length).toBe(before);
  m.host.remove();

  const two = mount(m.edits.at(-1)!);
  expect(rowsOf(two.host)).toEqual(["tts-add", "tts-en", "tts-uk"]);
  expect(values(two.sel("tts-add"))).toContain("ru");
  expect(values(two.sel("tts-add"))).not.toContain("uk");
  two.host.querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  expect(two.edits.at(-1)?.voice.tts).toEqual({ default: "macos-say", languages: { en: "kokoro-en" } });
  two.host.remove();

  const none = sampleView().settings;
  none.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk", ru: "qwen3-tts-ru" } };
  const all = mount(none);
  expect(rowsOf(all.host)).toEqual(["tts-add", "tts-en", "tts-uk", "tts-ru"]);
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

test("Listens with: the default is first and recommended; the Ukrainian fine-tune appears only once Ukrainian is added", () => {
  const s = sampleView().settings;
  s.voice.stt = "parakeet-tdt-0.6b-v3";
  s.voice.tts = { default: "macos-say", languages: { en: "kokoro-en" } };
  const texts = (x: HTMLSelectElement | null) => [...(x?.options ?? [])].filter((o) => o.text.includes("(recommended)")).map((o) => o.value);
  const m = mount(s, VOICE_MODELS);
  expect(values(m.sel("stt"))).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3"]);
  expect(texts(m.sel("stt"))).toEqual(["whisper-large-v3-turbo"]);
  m.choose("tts-add", "uk");
  const added = mount(m.edits.at(-1)!, VOICE_MODELS);
  expect(values(added.sel("stt"))).toEqual(["whisper-large-v3-turbo", "parakeet-tdt-0.6b-v3-uk", "parakeet-tdt-0.6b-v3"]);
  expect(texts(added.sel("stt"))).toEqual(["whisper-large-v3-turbo"]);
  expect(added.sel("stt")?.value).toBe("parakeet-tdt-0.6b-v3");
});

test("Listens with: an added language the listening model does not hear is named", () => {
  const s = sampleView().settings;
  s.voice.stt = "parakeet-tdt-0.6b-v3";
  s.voice.tts = { default: "macos-say", languages: { en: "kokoro-en", de: "macos-say" } };
  const note = (m: { host: HTMLElement }) => m.host.querySelector('[data-note="unheard"]')?.textContent;
  const m = mount(s, VOICE_MODELS);
  expect(note(m)).toBeUndefined();
  m.choose("tts-add", "ja");
  expect(note(mount(m.edits.at(-1)!, VOICE_MODELS))).toBe("This model does not hear Japanese.");
});
