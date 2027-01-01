import { afterEach, expect, test } from "bun:test";
import { answer, asked } from "../../ui/ask/ask.test-util.js";
import { listOn } from "../../ui/dropdown/dropdown.test-util.js";
import { DEFAULT_STT, recommendedVoice, VOICE_MODELS } from "@agentic/contracts";
import type { ModelState } from "../types.js";
import { voiceName } from "./speaker-rows.js";
import { closePages, HELPER, json, openVoice, picks, settle } from "./voice-page.test-util.js";

afterEach(closePages);

const here = (mb: number): ModelState => ({ state: "installed", bytes: mb * 1e6 });
const ready = { [DEFAULT_STT]: here(1615), pokka: here(497) };
const title = (p: Awaited<ReturnType<typeof openVoice>>) => p.main().querySelector(".v-stage-title")?.textContent;
const modes = (p: Awaited<ReturnType<typeof openVoice>>) => [...p.main().querySelectorAll<HTMLInputElement>('input[name="voice-mode"]')].map((i) => [i.value, i.checked]);

test("nothing saved means Easy, there is no Cloud without services, and a mode saves only itself", async () => {
  const p = await openVoice({ voice: { enabled: false } });
  const before = p.voice();
  expect(modes(p)).toEqual([["easy", true], ["manual", false]]);
  await p.pick("voice-mode", "manual");
  expect(p.voice()).toEqual({ ...before, mode: "manual" });
  await p.pick("voice-mode", "easy");
  expect(p.voice()).toEqual({ ...before, mode: "easy" });
  expect(p.posts).toEqual([]);
});

test("a saved cloud choice keeps Cloud on the page and stays as it was when another mode is chosen", async () => {
  const cloud = { services: ["gone"], hear: { service: "gone" } };
  const p = await openVoice({ voice: { mode: "cloud", cloud, listen: { en: "parakeet-tdt-0.6b-v3" } } });
  expect(modes(p)).toEqual([["easy", false], ["manual", false], ["cloud", true]]);
  expect(p.main().querySelector('[data-service="gone"]')?.textContent).toContain("Not in this Engine version");
  await p.pick("voice-mode", "easy");
  expect(p.voice()).toMatchObject({ mode: "easy", cloud, listen: { en: "parakeet-tdt-0.6b-v3" } });
});

test("the switch turns voice on without touching the mode, and the first line says what to press", async () => {
  const p = await openVoice({ voice: { enabled: false, mode: "manual" }, states: ready });
  expect(title(p)).toBe("Voice is off");
  await p.click("voice-enabled");
  await p.c.flush();
  expect(p.voice()).toMatchObject({ enabled: true, mode: "manual" });
  expect(title(p)).toBe("Press ⌥⇧Space and speak");
  expect(p.main().querySelector(".v-stage-sub")?.textContent).toBe("Speak English");
});

test("Easy names the added languages it hears, because no other is heard", async () => {
  const p = await openVoice({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: { uk: "pokka" } } }, states: ready });
  expect(p.main().querySelector(".v-stage-sub")?.textContent).toBe("Speak English or Ukrainian");
});

test("Voice asks for what is missing in one row, shows progress with Stop, and is ready when both models are here", async () => {
  const p = await openVoice({ states: { pokka: here(497) } });
  expect([title(p), p.main().querySelector(".v-stage-sub")?.textContent]).toEqual(["Almost ready to talk", "Engine needs a download first"]);
  expect(p.load("needed")?.dataset["load"]).toBe("missing");
  expect(p.load("needed")?.closest(".field")?.querySelector(".hint")?.textContent).toBe("1.6 GB, free");
  p.set({ pokka: here(497), [DEFAULT_STT]: { state: "downloading", bytes: 700e6 } });
  await p.click("load needed");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: DEFAULT_STT } }]);
  expect(p.load("needed")?.textContent).toBe("1.2 of 2.1 GBStop");
  const stop = p.named("load needed");
  stop.focus();
  p.set({ pokka: here(497), [DEFAULT_STT]: { state: "downloading", bytes: 1200e6 } });
  await p.tick();
  expect(p.load("needed")?.textContent).toBe("1.7 of 2.1 GBStop");
  expect(document.activeElement).toBe(stop);
  p.set(ready);
  await p.click("load needed");
  expect(p.posts.at(-1)).toEqual({ path: "/settings/voice-models/stop", body: { model: DEFAULT_STT } });
  expect([title(p), p.load("needed")]).toEqual(["Press ⌥⇧Space and speak", null]);
});

test("Easy waits for the small helper files too, and one press asks for all that is missing", async () => {
  const p = await openVoice({ states: { pokka: here(497), [HELPER.id]: { state: "missing", bytes: 0 } } });
  await p.click("load needed");
  expect(p.posts.map((x) => x.body)).toEqual([{ model: DEFAULT_STT }, { model: HELPER.id }]);
});

test("Delete asks first, says what stops and how much it frees; Cancel leaves the model and the keyboard where it was", async () => {
  const p = await openVoice({ states: { ...ready, "kokoro-en": here(345) } });
  const press = p.named("load unused");
  press.focus();
  await p.click("load unused");
  expect(asked()).toBe("Nothing you chose uses it. This frees 345 MB.");
  answer("Cancel");
  await settle();
  expect([p.load("unused")?.textContent, p.posts, document.activeElement === press]).toEqual(["DownloadedDelete", [], true]);
  await p.click("load unused");
  answer("Delete");
  await settle();
  expect(p.posts).toEqual([{ path: "/settings/voice-models/remove", body: { model: "kokoro-en" } }]);
});

test("what the setup in use needs has no Delete in the Voice tab, and a word says why; on Easy an older choice of Manual is not called unused", async () => {
  const p = await openVoice({ states: { ...ready, "kokoro-en": here(345) }, voice: { mode: "easy", tts: { default: "macos-say", languages: { en: "kokoro-en" } } } });
  for (const id of [DEFAULT_STT, "pokka"]) expect([p.host.querySelector(`[data-item="voice ${id}"]`)?.closest(".v-pick")?.querySelector(".v-used")?.textContent, p.has(`load pick ${id}`)]).toEqual(["In use", false]);
  expect(p.main().querySelector<HTMLElement>('[data-setting="voice-unused"]')!.hidden).toBe(true);
  await p.pick("voice-mode", "manual");
  await p.choose("speak en", "pokka");
  expect([p.load("speak en")?.textContent, p.has("load speak en"), p.languages().textContent?.includes("To delete the one in use, pick another first.")]).toEqual(["Downloaded", false, true]);
});

test("Easy uses the recommended voice of every added language, whatever Manual says", async () => {
  const p = await openVoice({ voice: { mode: "easy", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "macos-say", uk: "zonos3-mini" } } } });
  p.named("load missing tts").click();
  await settle();
  expect(p.posts.map((x) => x.body)).toEqual([{ model: "pokka" }]);
  expect(p.load("missing stt")?.dataset["load"]).toBe("missing");
});

const oneVoice = VOICE_MODELS.map((m) => ({ ...m, voices: [] }));
const twoVoices = oneVoice.map((m) => (m.id !== "pokka" ? m : {
  ...m,
  defaultVoice: "one",
  voices: [
    { id: "one", label: "Voice one", lang: "en" as const, gender: "neutral" as const, license: "CC0", credit: "Read by a volunteer." },
    { id: "two", label: "Voice two", lang: "uk" as const, gender: "neutral" as const, license: "CC0" },
  ],
}));

test("a choice of voice shows only for a model with several voices, and saves that model's voice alone", async () => {
  const one = await openVoice({ states: ready, models: oneVoice });
  expect(one.speaks().querySelectorAll('[name^="menu speaker"]').length).toBe(0);
  expect(one.speaks().querySelectorAll('[name^="menu voice-language"]').length).toBe(0);
  closePages();
  const p = await openVoice({ voice: { mode: "manual", speakers: { other: "x" } }, states: ready, models: twoVoices });
  expect(p.languages().querySelectorAll('[name^="menu speaker"]')).toHaveLength(1);
  expect(p.named("menu speaker en pokka").textContent).toBe("Voice one");
  await p.click("menu speaker en pokka");
  expect(picks(p)).toEqual(["one", "two"]);
  expect(p.pickRow("two").querySelector(".dd-text")?.textContent).toBe("Voice twoUkrainian");
  await p.click("pick two");
  await p.c.flush();
  expect(p.voice()).toMatchObject({ mode: "manual", speakers: { other: "x", "pokka": "two" } });
});

const rowText = (p: Awaited<ReturnType<typeof openVoice>>, label: string): string | undefined =>
  [...p.speaks().querySelectorAll(".field")].find((f) => f.querySelector(".field-label")?.textContent === label)?.textContent;

test("Easy asks for the voice's language first, then offers only the voices of that language", async () => {
  const p = await openVoice({ voice: { mode: "easy", speakers: { other: "x" }, tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka", pl: "pokka" } } }, states: ready });
  expect(rowText(p, "Voice language")).toStartWith("Voice languageThe language this voice speaks best.Ukrainian");
  expect(rowText(p, "Voice")).toBe("VoiceAlso speaks English. May mispronounce Polish.FemaleListen");
  await p.click("menu voice-language speaks pokka");
  expect(picks(p).slice(0, 5)).toEqual(["en", "pl", "uk", "ar", "bn"]);
  expect([...(p.openList()?.querySelectorAll(".dd-group-name") ?? [])].map((n) => n.textContent)).toEqual(["Your languages", "Other languages"]);
  expect(p.pickRow("en").textContent).toContain("11 voices");
  await p.click("pick en");
  await p.c.flush();
  expect(p.voice()).toMatchObject({ mode: "easy", speakers: { other: "x", pokka: "en-us-f" } });
  await p.click("menu speaker speaks pokka");
  expect(picks(p)).toHaveLength(11);
  expect(picks(p).every((id) => id.startsWith("en-"))).toBe(true);
  await p.click("pick en-gb-m2");
  await p.c.flush();
  expect(rowText(p, "Voice")).toStartWith("VoiceMay mispronounce Polish and Ukrainian.Male 2, UK");
  await p.click("menu voice-language speaks pokka");
  await p.click("pick en");
  await p.c.flush();
  expect(p.voice().speakers).toEqual({ other: "x", pokka: "en-gb-m2" });
});

test("the only voice of a language is shown with its own Listen that the keyboard reaches", async () => {
  const p = await openVoice({ voice: { mode: "easy", speakers: { pokka: "pl" } }, states: ready });
  expect(p.has("menu speaker speaks pokka")).toBe(false);
  expect(p.named("listen Polish, male").getAttribute("tabindex")).toBeNull();
});

test("inside one language every voice of a model has its own name", () => {
  expect(voiceName({ label: "Heart, English (US), female", lang: "en" })).toBe("Heart, female, US");
  for (const m of VOICE_MODELS) {
    const names = (m.voices ?? []).map((v) => `${v.lang} ${voiceName(v)}`);
    expect(new Set(names).size).toBe(names.length);
  }
});

test("Listen asks for the sample; an answer without one disables the button with a plain word", async () => {
  const p = await openVoice({ voice: { mode: "manual" }, states: ready, models: twoVoices });
  await p.click("menu speaker en pokka");
  await p.click("listen Voice two");
  expect(p.gets).toContain("/settings/voice-sample?model=pokka&voice=two");
  const listen = p.named("listen Voice two") as HTMLButtonElement;
  expect([listen.textContent, listen.getAttribute("aria-disabled")]).toEqual(["No sample yet", "true"]);
});

test("the way to the voice models closes the page in every mode, and tells no size of its own: On this Mac has the one total", async () => {
  for (const mode of ["easy", "manual", "cloud"] as const) {
    const p = await openVoice({ voice: { mode }, view: { usedBytes: 2_500_000_000 } });
    expect(p.main().querySelector('[data-setting="voice-models"]')?.textContent).toBe("Get more voice models");
    expect(p.main().textContent).not.toContain("models take");
    await p.click("all-voice-models");
    expect(p.opened()).toBe(1);
    closePages();
  }
});

test("models nothing uses are named in one row, and only a confirmed Delete removes them", async () => {
  const unused = (p: Awaited<ReturnType<typeof openVoice>>) => p.main().querySelector<HTMLElement>('[data-setting="voice-unused"]')!;
  const none = await openVoice({ states: ready });
  expect(unused(none).hidden).toBe(true);
  closePages();
  const p = await openVoice({ states: { ...ready, "holos-uk": here(540), "parakeet-tdt-0.6b-v3": here(2500) } });
  expect(unused(p).hidden).toBe(false);
  expect(unused(p).textContent).toContain("Nothing you chose uses them.");
  expect(unused(p).textContent).not.toContain("Pokka");
  await p.click("load unused");
  expect([p.posts, asked()]).toEqual([[], "Nothing you chose uses them. This frees 3.0 GB."]);
  answer("Delete");
  await settle();
  expect(p.posts.map((x) => x.body)).toEqual([{ model: "parakeet-tdt-0.6b-v3" }, { model: "holos-uk" }]);
  expect(p.posts.every((x) => x.path.endsWith("remove"))).toBe(true);
});

test("of several unused models, the one Engine refused to delete keeps its reason in the row until the next action on it", async () => {
  let isRefused = true;
  const states = { ...ready, "holos-uk": here(540), "parakeet-tdt-0.6b-v3": here(2500) };
  const p = await openVoice({ states, answer: (path, body) => (isRefused && path.endsWith("/remove") && JSON.stringify(body).includes("parakeet") ? json(409, { error: "busy", detail: "The model is still in use." }) : undefined) });
  const said = (): string[] => [...p.main().querySelectorAll(".error:not([hidden])")].map((x) => `${x.closest("[data-setting]")?.getAttribute("data-setting") ?? ""}: ${x.textContent ?? ""}`);
  const press = async (): Promise<void> => {
    await p.click("load unused");
    answer("Delete");
    await settle();
  };
  p.set({ ...ready, "parakeet-tdt-0.6b-v3": here(2500) });
  await press();
  expect(said()).toEqual(["voice-unused: Parakeet TDT 0.6B v3 (multilingual): The model is still in use."]);
  p.live.refresh();
  await settle();
  expect(said()).toEqual(["voice-unused: Parakeet TDT 0.6B v3 (multilingual): The model is still in use."]);
  isRefused = false;
  await press();
  expect(said()).toEqual([]);
});

test("a model the Engine still counts as used is never named as unused", async () => {
  const p = await openVoice({ states: { ...ready, "kokoro-en": here(345) }, view: { inUse: ["kokoro-en"] } });
  expect(p.main().querySelector<HTMLElement>('[data-setting="voice-unused"]')!.hidden).toBe(true);
});

test("with a cloud service the models of Manual are kept: they answer where the service cannot", async () => {
  const cloud = { services: ["x"], hear: { service: "x" }, speak: { service: "x", voice: "v", name: "V" } };
  const p = await openVoice({ voice: { mode: "cloud", cloud }, states: ready });
  expect(p.main().querySelector<HTMLElement>('[data-setting="voice-unused"]')!.hidden).toBe(true);
});

test("a voice that failed says why under the switch, and Try again asks for the same model", async () => {
  const f = { lang: "en", model: "pokka", fallback: "macos-say", why: "OSError", during: "loading" as const, trying: false };
  const p = await openVoice({ states: ready, view: { fallbacks: [{ ...f, label: "My voice" } as typeof f] } });
  const slot = p.main().querySelector<HTMLElement>('[data-setting="voice-on"] [data-fallback="en"]')!;
  expect(slot.textContent).toContain("The macOS system voice speaks instead");
  expect(slot.textContent).toContain("My voice did not load (OSError).");
  slot.querySelector("button")!.click();
  await settle();
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "pokka" } }]);
});

test("a voice that failed for many languages is named once, under an added one", async () => {
  const f = { model: "pokka", fallback: "macos-say", why: "OSError", during: "loading" as const, trying: false };
  const p = await openVoice({ states: ready, view: { fallbacks: ["ar", "en", "uk"].map((lang) => ({ ...f, lang })) } });
  const said = [...p.main().querySelectorAll<HTMLElement>("[data-fallback]")].filter((n) => n.textContent !== "");
  expect(said.map((n) => n.dataset["fallback"])).toEqual(["en"]);
});

test("Get more voice models credits the voices that ask for it", async () => {
  const p = await openVoice({ models: twoVoices });
  expect(p.library().querySelector(".v-credits")?.textContent).not.toContain("Read by a volunteer");
  await p.pick("voice-library", "tts");
  expect([...p.library().querySelectorAll(".v-credits li")].map((n) => n.textContent)).toContain("Voice one: Read by a volunteer (CC0)");
});

test("Get more voice models credits the authors of a listening model that asks for it", async () => {
  const p = await openVoice();
  await p.pick("voice-library", "stt");
  const credits = p.library().querySelector(".v-credits")?.textContent;
  expect(p.library().textContent).toContain("Licences and credits");
  for (const author of ["NVIDIA", "Moondream", "Yuri Ihnatov", "CC-BY-4.0"]) expect(credits).toContain(author);
});

test("a voice can be heard before its model is downloaded", async () => {
  const p = await openVoice({ voice: { speakers: { pokka: "pl" } } });
  await p.click("listen Polish, male");
  expect(p.gets).toContain("/settings/voice-sample?model=pokka&voice=pl");
});

const many = VOICE_MODELS.find((m) => (m.voices?.length ?? 0) > 30)!;

test("the voices of the row's language come first, then of the other languages it speaks here, and the menu says when a choice is heard", async () => {
  const p = await openVoice({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: many.id, pl: many.id } } } });
  await p.click(`menu speaker pl ${many.id}`);
  const shown = picks(p);
  expect(shown).toHaveLength(many.voices!.length);
  expect(shown.slice(0, 3)).toEqual(["pl", "uk", "en-us-f"]);
  expect(p.openList()?.querySelector(".dd-foot")?.textContent).toBe("One voice for Polish and Ukrainian. You will hear a new voice from the next conversation.");
  await p.click("pick pl");
  await p.c.flush();
  expect(p.voice().speakers).toEqual({ [many.id]: "pl" });
  await p.click("menu speak pl");
  expect(p.openList()?.querySelector(".dd-aside")?.closest<HTMLElement>("[data-pick]")?.dataset["pick"]).toBe(recommendedVoice("pl"));
});

test("a credit shared by every voice of a model is said once, under the model's name", async () => {
  const p = await openVoice();
  await p.pick("voice-library", "tts");
  const lines = [...p.library().querySelectorAll(".v-credits li")].map((n) => n.textContent);
  expect(lines).toContain("Kokoro (English): Kokoro-82M, hexgrad (Apache-2.0)");
  expect(lines).toContain("Ukrainian, female: OpenTTS Ukrainian, Yehor Smoliakov (Apache-2.0)");
  expect(new Set(lines).size).toBe(lines.length);
});

test("opening the reply language closes a voice menu and stays marked as open; news about downloads leaves it open", async () => {
  const p = await openVoice({ voice: { mode: "easy" }, states: { pokka: here(345), [DEFAULT_STT]: { state: "downloading", bytes: 700e6 } } });
  await p.click("menu speaker speaks pokka");
  expect(picks(p)).not.toEqual([]);
  const reply = listOn(p.languages(), "replyLanguage");
  reply.open();
  expect(picks(p)).toEqual([]);
  expect(p.named("menu speaker speaks pokka").getAttribute("aria-expanded")).toBe("false");
  expect(reply.isOpen()).toBe(true);
  p.set({ pokka: here(345), [DEFAULT_STT]: { state: "downloading", bytes: 1200e6 } });
  await p.tick();
  expect(p.load("needed")?.textContent).toBe("1.7 of 2.1 GBStop");
  expect([reply.isOpen(), reply.trigger.isConnected, document.activeElement === reply.trigger]).toEqual([true, true, true]);
});
