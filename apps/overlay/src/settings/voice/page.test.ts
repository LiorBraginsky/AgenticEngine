import { afterEach, expect, test } from "bun:test";
import { listOn } from "../../ui/dropdown/dropdown.test-util.js";
import { DEFAULT_STT, recommendedVoice, VOICE_MODELS } from "@agentic/contracts";
import type { ModelState } from "../types.js";
import { closePages, HELPER, openVoice, picks, settle } from "./voice-page.test-util.js";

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
  expect(p.main().querySelector('[data-service="gone"]')?.textContent).toContain("Not available in this version of Engine.");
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
  expect(p.main().querySelector(".v-stage-sub")?.textContent).toBe("Speak English.");
});

test("Easy asks for what is missing, shows progress with Stop, and is ready when both models are here", async () => {
  const p = await openVoice({ states: { pokka: here(497) } });
  expect(title(p)).toBe("Almost ready to talk");
  expect(p.load("easy-hear")?.dataset["load"]).toBe("missing");
  expect(p.load("easy-speak")?.textContent).toBe("DownloadedDelete");
  p.set({ pokka: here(497), [DEFAULT_STT]: { state: "downloading", bytes: 700e6 } });
  await p.click("load easy-hear");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: DEFAULT_STT } }]);
  expect(p.load("easy-hear")?.textContent).toBe("0.7 of 1.6 GBStop");
  const stop = p.named("load easy-hear");
  stop.focus();
  p.set({ pokka: here(497), [DEFAULT_STT]: { state: "downloading", bytes: 1200e6 } });
  await p.tick();
  expect(p.load("easy-hear")?.textContent).toBe("1.2 of 1.6 GBStop");
  expect(document.activeElement).toBe(stop);
  p.set(ready);
  await p.click("load easy-hear");
  expect(p.posts.at(-1)).toEqual({ path: "/settings/voice-models/stop", body: { model: DEFAULT_STT } });
  expect(title(p)).toBe("Press ⌥⇧Space and speak");
});

test("Easy waits for the small helper files too, and one press asks for all that is missing", async () => {
  const p = await openVoice({ states: { pokka: here(497), [HELPER.id]: { state: "missing", bytes: 0 } } });
  await p.click("load easy-hear");
  expect(p.posts.map((x) => x.body)).toEqual([{ model: DEFAULT_STT }, { model: HELPER.id }]);
});

test("Delete asks first with the size, Keep leaves the model, and the second Delete removes it", async () => {
  const p = await openVoice({ states: ready });
  await p.click("load easy-hear");
  expect(p.load("easy-hear")?.textContent).toBe("Free up 1.6 GB?DeleteKeep");
  expect(document.activeElement?.textContent).toBe("Keep");
  await p.click("load easy-hear");
  expect(p.load("easy-hear")?.textContent).toBe("DownloadedDelete");
  expect(p.posts).toEqual([]);
  await p.click("load easy-hear");
  await p.click("ask easy-hear");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/remove", body: { model: DEFAULT_STT } }]);
});

test("Easy uses the recommended voice of every added language, whatever Manual says", async () => {
  const p = await openVoice({ voice: { mode: "easy", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "macos-say", uk: "zonos3-mini" } } } });
  p.named("load easy-speak").click();
  await settle();
  expect(p.posts.map((x) => x.body)).toEqual([{ model: "pokka" }]);
  expect(p.load("easy-hear")?.dataset["load"]).toBe("missing");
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
  expect(one.main().querySelectorAll(".v-speaker").length).toBe(0);
  for (const mode of ["easy", "manual"] as const) {
    const p = await openVoice({ voice: { mode, speakers: { other: "x" } }, states: ready, models: twoVoices });
    const where = mode === "easy" ? "easy" : "en";
    expect(p.main().querySelectorAll(".v-speaker")).toHaveLength(1);
    expect(p.named(`menu speaker ${where} pokka`).textContent).toBe("Voice one");
    await p.click(`menu speaker ${where} pokka`);
    expect(picks(p)).toEqual(["one", "two"]);
    expect(p.main().querySelector('[data-pick="two"]')?.textContent).toBe("Voice twoUkrainian");
    await p.click("pick two");
    await p.c.flush();
    expect(p.voice()).toMatchObject({ mode, speakers: { other: "x", "pokka": "two" } });
    closePages();
  }
});

test("Listen asks for the sample; an answer without one disables the button with a plain word", async () => {
  const p = await openVoice({ states: ready, models: twoVoices });
  await p.click("menu speaker easy pokka");
  await p.click("listen Voice two");
  expect(p.gets).toContain("/settings/voice-sample?model=pokka&voice=two");
  const listen = p.named("listen Voice two") as HTMLButtonElement;
  expect([listen.textContent, listen.getAttribute("aria-disabled")]).toEqual(["No sample yet", "true"]);
});

test("the last line always says how much the voice models take, in every mode", async () => {
  for (const mode of ["easy", "manual", "cloud"] as const) {
    const p = await openVoice({ voice: { mode }, view: { usedBytes: 2_500_000_000 } });
    expect(p.main().querySelector('[data-setting="voice-models"]')?.textContent).toBe("Voice models take 2.5 GB on this Mac.All voice models");
    await p.click("all-voice-models");
    expect(p.opened()).toBe(1);
    closePages();
  }
  const none = await openVoice();
  expect(none.main().querySelector('[data-note="disk"]')?.textContent).toBe("No voice models on this Mac yet.");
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
  expect(p.posts).toEqual([]);
  await p.click("ask unused");
  expect(p.posts.map((x) => x.body)).toEqual([{ model: "parakeet-tdt-0.6b-v3" }, { model: "holos-uk" }]);
  expect(p.posts.every((x) => x.path.endsWith("remove"))).toBe(true);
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

test("All voice models credits the voices that ask for it", async () => {
  const p = await openVoice({ models: twoVoices });
  expect(p.library().textContent).not.toContain("Voice credits");
  await p.pick("voice-library", "tts");
  expect(p.library().querySelector(".v-credits")?.textContent).toBe("Voice one: Read by a volunteer (CC0)");
});

test("All voice models credits the authors of a listening model that asks for it", async () => {
  const p = await openVoice();
  await p.pick("voice-library", "stt");
  const credits = p.library().querySelector(".v-credits")?.textContent;
  expect(p.library().textContent).toContain("Model credits");
  for (const author of ["NVIDIA", "Moondream", "Yuri Ihnatov", "CC-BY-4.0"]) expect(credits).toContain(author);
});

test("a voice can be heard before its model is downloaded", async () => {
  const p = await openVoice();
  await p.click("menu speaker easy pokka");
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
  expect(p.main().querySelector('[data-note="next-conversation"]')?.textContent).toBe("One voice for Polish and Ukrainian. You will hear a new voice from the next conversation.");
  await p.click("pick pl");
  await p.c.flush();
  expect(p.voice().speakers).toEqual({ [many.id]: "pl" });
  await p.click("menu speak pl");
  expect(p.main().querySelector(".v-item-mark")?.closest<HTMLElement>("[data-pick]")?.dataset["pick"]).toBe(recommendedVoice("pl"));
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
  const p = await openVoice({ voice: { mode: "easy" }, states: { "kokoro-en": here(345), [DEFAULT_STT]: { state: "downloading", bytes: 700e6 } } });
  await p.click("menu speaker easy kokoro-en");
  expect(p.host.querySelector("[data-popover]")).not.toBeNull();
  const reply = listOn(p.main(), "replyLanguage");
  reply.open();
  expect(p.host.querySelector("[data-popover]")).toBeNull();
  expect(p.named("menu speaker easy kokoro-en").getAttribute("aria-expanded")).toBe("false");
  expect(reply.isOpen()).toBe(true);
  p.set({ "kokoro-en": here(345), [DEFAULT_STT]: { state: "downloading", bytes: 1200e6 } });
  await p.tick();
  expect(p.load("easy-hear")?.textContent).toBe("1.2 of 1.6 GBStop");
  expect([reply.isOpen(), reply.trigger.isConnected, document.activeElement === reply.trigger]).toEqual([true, true, true]);
});
