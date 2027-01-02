import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { answer } from "../../ui/ask/ask.test-util.js";
import { pointsIn } from "../../ui/tooltip/tooltip.test-util.js";
import type { ModelState } from "../types.js";
import { closePages, json, openVoice, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";

afterEach(closePages);

const EAR = "whisper-large-v3-turbo";
const OTHER_EAR = "engine-parakeet";
const here = (mb: number): ModelState => ({ state: "installed", bytes: mb * 1e6 });
const HERE = { [EAR]: here(1615), [OTHER_EAR]: here(1255), pokka: here(497), "kokoro-en": here(345) };
const TWO = { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } as const;
const service = (id: string, label: string, more: Partial<VoiceServiceView> = {}): VoiceServiceView => ({ id, label, hears: true, speaks: true, listsVoices: true, key: "present", connected: false, ...more });
const NORTH = service("north", "Northwind", { starter: { id: "v1", name: "Ada", languages: ["en", "pl"] }, terms: { text: "Northwind keeps nothing.", at: "https://north.invalid/data" } });
const QUIET = service("quiet", "Fernsound", { listsVoices: false });
const EARS = service("ears", "Eastwind", { speaks: false, listsVoices: false, note: "Does not know every language. It hears 35, without Arabic." });
const LOST = service("lost", "Larkspur", { key: "missing" });
const VOICES = { reachable: true as const, voices: [{ id: "v1", name: "Ada", note: "warm", sample: true }, { id: "v2", name: "Bruno", sample: false }] };

const open = (o: OpenOptions = {}) => openVoice({ states: HERE, voices: VOICES, ...o, voice: { mode: "manual", tts: { ...TWO, languages: { ...TWO.languages } }, ...o.voice } });
const rows = (page: HTMLElement): [string | undefined, string][] =>
  [...page.querySelectorAll<HTMLElement>(".v-pick")].map((r) => [r.querySelector<HTMLElement>("[data-item]")?.dataset["item"], r.querySelector(".v-used")?.textContent ?? ""]);
const pressed = (page: HTMLElement): (string | undefined)[] => [...page.querySelectorAll<HTMLElement>('.v-pick [aria-pressed="true"]')].map((r) => r.dataset["item"]);
const press = async (p: VoicePageUnderTest, page: HTMLElement, item: string): Promise<void> => {
  page.querySelector<HTMLElement>(`[data-item="${item}"]`)!.click();
  await settle();
  await p.c.flush();
  await settle();
};
const note = (page: HTMLElement, id: string): string => (id === "moves" ? pointsIn(page.querySelector('[data-note="moves"]')).map((x) => x.text).join(" ") : page.querySelector(`[data-note="${id}"]:not([hidden])`)?.textContent ?? "");
const inSight = (page: HTMLElement): string[] => [...page.querySelectorAll('[data-note="in-sight"]')].map((p) => p.textContent);
const sub = (page: HTMLElement, item: string): string | undefined => page.querySelector(`[data-item="${item}"] .ds-press-sub`)?.textContent;
const data = (page: HTMLElement, id: string): HTMLElement => page.querySelector<HTMLElement>(`[data-terms="${id}"]`)!;

test("Listens and Speaks list only what is on this Mac and mark what works now; a model that is not in use shows its size and Delete", async () => {
  const p = await open();
  expect(rows(p.listens())).toEqual([[`voice ${OTHER_EAR}`, ""], [`voice ${EAR}`, "In use"]]);
  expect(rows(p.speaks())).toEqual([["voice kokoro-en", ""], ["voice pokka", "In use"], ["voice macos-say", ""]]);
  expect(p.load(`pick ${OTHER_EAR}`)?.textContent).toBe("1.3 GBDelete");
  expect(p.load(`pick ${EAR}`)).toBeNull();
  expect(p.listens().querySelector(".st-lead")?.textContent).toBe("You speak English and Ukrainian");
});

test("a press moves every language the model knows, leaves the others, and the pickers of the Voice tab follow", async () => {
  const p = await open();
  await press(p, p.speaks(), "voice kokoro-en");
  expect(p.voice()).toMatchObject({ mode: "manual", tts: { languages: { en: "kokoro-en", uk: "pokka" } } });
  expect(rows(p.speaks())).toEqual([["voice kokoro-en", "In use for English"], ["voice pokka", "In use for Ukrainian"], ["voice macos-say", ""]]);
  expect(pressed(p.speaks())).toEqual(["voice kokoro-en"]);
  expect(p.named("menu speak en").textContent).toContain("Kokoro");
  await press(p, p.listens(), `voice ${OTHER_EAR}`);
  expect([p.voice().stt, pressed(p.listens())]).toEqual([OTHER_EAR, [`voice ${OTHER_EAR}`]]);
  expect((document.activeElement as HTMLElement).dataset["item"]).toBe(`voice ${OTHER_EAR}`);
});

test("a choice made in the Voice tab shows on the pages at once", async () => {
  const p = await open();
  await p.choose("speak uk", "macos-say");
  expect(rows(p.speaks())).toEqual([["voice kokoro-en", ""], ["voice pokka", "In use for English"], ["voice macos-say", "In use for Ukrainian"]]);
});

test("a choice the engine refused leaves In use on the voice that still speaks", async () => {
  const p = await open({ refuseSave: () => true });
  await press(p, p.speaks(), "voice kokoro-en");
  expect(pressed(p.speaks())).toEqual(["voice kokoro-en"]);
  expect(rows(p.speaks())).toEqual([["voice kokoro-en", ""], ["voice pokka", "In use"], ["voice macos-say", ""]]);
});

test("on Easy the page says beforehand that a choice moves Voice to Manual, and what the person had in Manual comes back as it was left", async () => {
  const p = await open({ voice: { mode: "easy", stt: OTHER_EAR, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "macos-say" } } } });
  expect(note(p.listens(), "moves")).toBe("Voice is on Easy, so Engine picks the models. Choose another one here and Voice moves to Manual. English will speak with Kokoro again. Ukrainian will speak with macOS system voice again.");
  expect(note(p.speaks(), "moves")).toBe("Voice is on Easy, so Engine picks the models. Choose another one here and Voice moves to Manual. If the voice you choose does not know Ukrainian, macOS system voice will speak it again. Engine Parakeet will hear you again.");
  expect([pressed(p.listens()), pressed(p.speaks())]).toEqual([[`voice ${EAR}`], ["voice pokka"]]);
  await press(p, p.listens(), `voice ${EAR}`);
  expect(p.voice().mode).toBe("easy");
  await press(p, p.listens(), `voice ${OTHER_EAR}`);
  expect(p.voice()).toMatchObject({ mode: "manual", stt: OTHER_EAR, tts: { languages: { en: "kokoro-en", uk: "macos-say" } } });
  expect(note(p.listens(), "moves")).toBe("");
});

const EASY = { mode: "easy", stt: EAR, tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } } as const;

test("leaving Easy keeps every older pick of Manual but the pressed one, and says so before, also when the older pick is not on this Mac", async () => {
  const p = await open({ voice: structuredClone(EASY) });
  expect(note(p.speaks(), "moves")).toEndWith("If the voice you choose does not know Ukrainian, HolosTTS will speak it again, but it is no longer offered. Pick another voice.");
  await press(p, p.speaks(), "voice kokoro-en");
  expect(p.voice()).toMatchObject({ mode: "manual", stt: EAR, tts: { languages: { en: "kokoro-en", uk: "holos-uk" } } });
});

test("chosen voices that are not here: Download names only what can come, and one no longer offered is told apart", async () => {
  const p = await open({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } } }, states: { "kokoro-en": { state: "missing", bytes: 0 } } });
  expect(p.speaks().querySelector('[data-note="missing"]')?.textContent).toStartWith("Kokoro (English) is chosen, but it is not on this Mac yet.");
  expect(p.speaks().querySelector('[data-note="lost"]')?.textContent).toBe("HolosTTS (Ukrainian) is chosen, but Engine no longer offers it. Pick another voice.");
});

test("a language with no older pick keeps the voice Easy used", async () => {
  const p = await open({ voice: { mode: "easy", tts: { default: "macos-say", languages: {} } } });
  expect(note(p.listens(), "moves")).toEndWith("Voice moves to Manual.");
  await press(p, p.listens(), `voice ${OTHER_EAR}`);
  expect(p.voice()).toMatchObject({ mode: "manual", stt: OTHER_EAR, tts: { languages: { en: "pokka" } } });
});

test("a service chosen on Easy brings back the older picks of the other job, and the page said so", async () => {
  const p = await open({ voice: structuredClone(EASY), services: [NORTH], states: { ...HERE, "holos-uk": here(540) } });
  expect(note(p.listens(), "moves")).toEndWith("Choose a service and Voice moves to Cloud. English will speak with Kokoro again. Ukrainian will speak with HolosTTS again.");
  await press(p, p.listens(), "service north");
  expect(p.voice()).toMatchObject({ mode: "cloud", cloud: { hear: { service: "north" } }, tts: { languages: { en: "kokoro-en", uk: "holos-uk" } } });
});

test("a service keeps the languages that stay on this Mac; the page names them, what stays and what it drops before the press", async () => {
  const p = await open({ services: [NORTH], voice: { cloud: { services: ["north"], hear: { service: "north" }, localLanguages: ["uk"] } } });
  p.live.opened("speaks");
  await settle();
  expect(note(p.speaks(), "moves")).toBe("Choose a service and Voice moves to Cloud. Listens stays with Whisper large-v3-turbo on this Mac. Choosing a service drops your older choice for Listens, Northwind. With a service, Ukrainian stays with Pokka on this Mac.");
  await press(p, p.speaks(), "service north v2");
  expect(p.voice().cloud).toEqual({ services: ["north"], speak: { service: "north", voice: "v2", name: "Bruno" }, localLanguages: ["uk"] });
  expect(rows(p.speaks())).toContainEqual(["voice pokka", "In use for Ukrainian"]);
});

test("a service's voice is not in use when every language speaks on this Mac, and the row says so", async () => {
  const speak = { service: "north", voice: "v2", name: "Bruno" };
  const p = await open({ services: [NORTH], voice: { mode: "cloud", cloud: { services: ["north"], speak, localLanguages: ["en", "uk"] } } });
  p.live.opened("speaks");
  await settle();
  expect(rows(p.speaks())).toContainEqual(["service north v2", ""]);
  expect(p.speaks().querySelector('[data-item="service north v2"] .ds-press-sub')?.textContent).toBe("Chosen. This Mac speaks your languages");
  await p.choose("cloud-speak en", "service");
  expect(rows(p.speaks())).toContainEqual(["service north v2", "In use"]);
});

test("a chosen service whose key can't be used stays on both pages, marked as chosen, with the problem and the way to it", async () => {
  const words = { missing: "Its key is missing", denied: "macOS won't share its key", unavailable: "Can't read the Keychain" } as const;
  for (const [key, problem] of Object.entries(words) as [keyof typeof words, string][]) {
    const p = await open({ services: [{ ...NORTH, key }, QUIET], voice: { mode: "cloud", cloud: { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } } } });
    p.live.opened("speaks");
    await settle();
    for (const [page, item] of [[p.listens(), "service north"], [p.speaks(), "service north v1"]] as const) {
      const row = page.querySelector<HTMLElement>(`[data-item="${item}"]`)!;
      expect([row.getAttribute("aria-pressed"), row.querySelector(".ds-press-sub")?.textContent, page.textContent?.includes("In use")]).toEqual(["true", `Chosen. ${problem}`, false]);
      page.querySelector<HTMLElement>('[name="fix north"]')!.click();
    }
    expect(p.fixed()).toEqual(["speech:north", "speech:north"]);
    expect(p.gets.some((g) => g.includes("voices?service=north"))).toBe(false);
    closePages();
  }
});

test("before Engine has read what is on this Mac, Listens does not say that there is no model", async () => {
  const p = await open({ isDown: true });
  expect([p.listens().querySelector('[data-note="none"]')?.textContent, note(p.listens(), "voice-problem")]).toStrictEqual([undefined, "Engine unreachable. Is it running?"]);
  p.setUp(true);
  p.live.refresh();
  await settle();
  expect(rows(p.listens())).toHaveLength(2);
});

test("a model that knows none of your languages can't be chosen and says which are not listed", async () => {
  const p = await open({ voice: { tts: { default: "macos-say", languages: { en: "pokka" } } }, states: { ...HERE, "holos-uk": here(540) } });
  const holos = p.speaks().querySelector<HTMLElement>('[data-item="voice holos-uk"]')!;
  expect([holos.getAttribute("aria-disabled"), holos.querySelector(".ds-press-sub")?.textContent]).toEqual(["true", "Ukrainian. English not listed"]);
  await press(p, p.speaks(), "voice holos-uk");
  expect(p.voice().tts.languages).toEqual({ en: "pokka" });
});

test("a chosen model that is not on this Mac is not in the list, but the page says so and offers the download", async () => {
  const p = await open({ states: { pokka: here(497) } });
  expect(p.listens().querySelector('[data-note="none"]')?.textContent).toBe("No listening model on this Mac yet.");
  expect(note(p.listens(), "missing")).toStartWith("Whisper large-v3-turbo is chosen, but it is not on this Mac yet.");
  await p.click("load missing stt");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: EAR } }]);
});

test("on Easy one line says that a choice turns Easy off, no other setup says it; what will not be heard, a download and what is dropped stay in sight", async () => {
  const easy = (p: VoicePageUnderTest): boolean => p.listens().textContent.includes("Choosing a model turns Easy off");
  const calm = await open({ voice: { mode: "easy" } });
  expect([easy(calm), inSight(calm.listens())]).toEqual([true, []]);
  closePages();
  const manual = await open({ states: { ...PARAKEET_ONLY, "parakeet-tdt-0.6b-v3": here(2510) }, voice: structuredClone(DEAF) });
  expect([easy(manual), inSight(manual.listens())]).toEqual([false, ["If the model you choose does not know Japanese, Engine will download Whisper large-v3-turbo, 1.6 GB, and will not hear it until then."]]);
  closePages();
  const dropping = await open({ services: [NORTH], voice: { cloud: { services: ["old"], speak: { service: "old", voice: "x", name: "X" } } } });
  expect(inSight(dropping.listens())).toEqual(["Choosing a service drops your older choice for Speaks, X from old."]);
});

const BRIEF = { badge: "Not private", line: "People may read it", points: [{ title: "Who reads", text: "People at North." }] };

test("the badge of a service: its short note, else its terms, else not checked; never for an address of your own", async () => {
  const own = service("custom", "Custom provider", { custom: true });
  const cloud = { services: ["custom"], custom: { baseUrl: "http://127.0.0.1:9000", hearModel: "ears" } };
  const p = await open({ services: [{ ...NORTH, terms: { ...NORTH.terms!, brief: BRIEF } }, QUIET, own], voice: { cloud } });
  const badge = (id: string): string | undefined => p.listens().querySelector(`[data-terms="${id}"] .ds-badge`)?.textContent;
  expect([badge("north"), badge("quiet"), badge("custom")]).toStrictEqual(["Not private", "Terms not checked", undefined]);
  expect(p.listens().querySelector('[data-item="service custom"]')).not.toBeNull();
  expect(pointsIn(data(p.listens(), "north")).at(-1)).toEqual(BRIEF.points[0]!);
});

test("under a name on Listens, Speaks and Get more voice models stand at most six words", async () => {
  const languages = { en: "pokka", uk: "pokka", ja: "macos-say", pl: "pokka" } as const;
  for (const mode of ["easy", "manual", "cloud"] as const) {
    const cloud = { services: ["north"], ...(mode === "cloud" ? { hear: { service: "north" }, speak: { service: "north", voice: "v2", name: "Bruno" } } : {}) };
    const p = await open({ services: [NORTH, QUIET, EARS], voice: { mode, cloud, tts: { default: "macos-say", languages } } });
    p.live.opened("speaks");
    await settle();
    const lines = [p.listens(), p.speaks(), p.library()].flatMap((page) => [...page.querySelectorAll(".ds-press-sub, .field-text > .hint, .v-row-text > .hint, [data-note^='sends ']")].map((n) => n.textContent));
    expect(lines.length).toBeGreaterThan(15);
    expect(lines.filter((l) => l.split(" ").length > 6)).toEqual([]);
    closePages();
  }
});

test("services with a key can hear: the page says where your voice goes and that Voice moves to Cloud, and an older cloud voice is not switched on by it", async () => {
  const p = await open({ services: [{ ...NORTH, note: "Lists 2 languages for its voices." }, QUIET, EARS, LOST], voice: { cloud: { services: ["old"], speak: { service: "old", voice: "x", name: "X" } } } });
  expect(rows(p.listens()).slice(2).map(([id]) => id)).toEqual(["service north", "service quiet", "service ears"]);
  expect([sub(p.listens(), "service north"), sub(p.listens(), "service ears"), note(p.listens(), "about ears")]).toEqual(["Your voice goes to Northwind", "Your voice goes to Eastwind", "Does not know every language."]);
  expect(pointsIn(data(p.listens(), "ears"))[0]?.text).toBe("Your voice goes to Eastwind. Does not know every language. It hears 35, without Arabic.");
  expect(pointsIn(data(p.listens(), "north"))[0]).toEqual({ title: "When it listens", text: "Your voice goes to Northwind. Languages not listed." });
  expect(data(p.listens(), "north").textContent).toContain("Northwind keeps nothing. Northwind data terms");
  expect(note(p.listens(), "moves")).toBe("Choose a service and Voice moves to Cloud. Speaks stays with Pokka on this Mac. Choosing a service drops your older choice for Speaks, X from old.");
  await press(p, p.listens(), "service north");
  expect(p.voice()).toMatchObject({ mode: "cloud", tts: { languages: { en: "pokka", uk: "pokka" } } });
  expect(p.voice().cloud).toEqual({ services: ["old", "north"], hear: { service: "north" } });
  expect([pressed(p.listens()), pressed(p.speaks())]).toEqual([["service north"], ["voice pokka"]]);
  await press(p, p.listens(), `voice ${EAR}`);
  expect(p.voice().cloud).toEqual({ services: ["old", "north"] });
  expect(pressed(p.listens())).toEqual([`voice ${EAR}`]);
});

test("a service's voice speaks every language, also one it does not list; the page says so and a voice on this Mac can take that language", async () => {
  const p = await open({ services: [NORTH, QUIET], states: { ...HERE, "holos-uk": here(540) } });
  p.live.opened("speaks");
  await settle();
  expect(note(p.speaks(), "sends north")).toBe("Sends Engine's answers. Ukrainian not listed");
  expect(pointsIn(data(p.speaks(), "north"))[0]?.text).toBe("The text of answers goes to Northwind. English and Polish. Ukrainian not listed.");
  expect([note(p.speaks(), "sends quiet"), note(p.speaks(), "about quiet")]).toEqual(["Sends Engine's answers", "Languages not listed."]);
  expect(pointsIn(data(p.speaks(), "quiet"))[0]?.text).toBe("The text of answers goes to Fernsound. Languages not listed.");
  expect(note(p.speaks(), "voices quiet")).toBe("Fernsound does not list its voices.");
  await press(p, p.speaks(), "service north v2");
  expect(p.voice().cloud).toEqual({ services: ["north"], speak: { service: "north", voice: "v2", name: "Bruno" } });
  expect(pressed(p.speaks())).toEqual(["service north v2"]);
  expect(p.speaks().textContent).toContain("Northwind doesn't list this language. Its voice speaks it anyway. If it sounds bad, pick a voice on this Mac.");
  await press(p, p.speaks(), "voice holos-uk");
  expect(p.voice().cloud).toMatchObject({ speak: { voice: "v2" }, localLanguages: ["uk"] });
  expect(pressed(p.speaks())).toEqual(["voice holos-uk", "service north v2"]);
  expect(p.speaks().textContent).toContain("Northwind doesn't list this language. A voice on this Mac speaks it.");
  await press(p, p.speaks(), "voice pokka");
  expect(p.voice()).toMatchObject({ mode: "cloud", tts: { languages: { en: "pokka", uk: "pokka" } } });
  expect(p.voice().cloud).toEqual({ services: ["north"] });
});

test("the voices of a service are asked for when Speaks opens, page by page, and a refusal is said", async () => {
  const p = await open({ services: [NORTH], voices: { ...VOICES, next: "2" } });
  const asked = (): string[] => p.gets.filter((g) => g.startsWith("/settings/voice-services/voices"));
  expect(asked()).toEqual([]);
  p.live.opened("speaks");
  expect(note(p.speaks(), "voices north")).toBe("Loading voices…");
  await settle();
  expect(rows(p.speaks()).slice(3).map(([id]) => id)).toEqual(["service north v1", "service north v2"]);
  await p.click("more north");
  expect(asked()).toEqual(["/settings/voice-services/voices?service=north&q=", "/settings/voice-services/voices?service=north&q=&cursor=2"]);
  p.live.opened("speaks");
  await settle();
  expect(asked()).toHaveLength(2);
  closePages();
  const refused = await open({ services: [NORTH], voices: { reachable: false, reason: "refused" } });
  refused.live.opened("speaks");
  await settle();
  expect(refused.speaks().querySelector('.error[data-note="voices north"]')?.textContent).not.toBe("");
});

test("with Voice off the page says a choice waits and leads to the switch; Get more voice models opens on the right kind", async () => {
  const p = await open({ voice: { enabled: false } });
  expect(note(p.speaks(), "voice-off")).toStartWith("Voice is off. What you choose here works once you turn it on.");
  await p.click("open-voice");
  expect(p.toVoice()).toBe(1);
  p.speaks().querySelector<HTMLElement>('[name="get-voice"]')!.click();
  expect([p.opened(), p.library().querySelector<HTMLInputElement>('[name="voice-library"]:checked')?.value]).toEqual([1, "tts"]);
  p.listens().querySelector<HTMLElement>('[name="get-voice"]')!.click();
  expect([p.opened(), p.library().querySelector<HTMLInputElement>('[name="voice-library"]:checked')?.value]).toEqual([2, "stt"]);
});

const PARAKEET_ONLY = { [OTHER_EAR]: here(1255), pokka: here(497), "kokoro-en": here(345) };
const WITH_JAPANESE = { default: "macos-say", languages: { en: "pokka", ja: "macos-say" } } as const;

test("from a service to a model on this Mac: the page says which language Engine will not hear until its model is downloaded", async () => {
  const p = await open({ services: [NORTH], states: PARAKEET_ONLY, voice: { mode: "cloud", stt: EAR, tts: structuredClone(WITH_JAPANESE), cloud: { services: ["north"], hear: { service: "north" } } } });
  expect(note(p.listens(), "moves")).toBe("If the model you choose does not know Japanese, Engine will download Whisper large-v3-turbo, 1.6 GB, and will not hear it until then.");
  await press(p, p.listens(), `voice ${OTHER_EAR}`);
  expect(p.voice()).toMatchObject({ stt: EAR, listen: { en: OTHER_EAR } });
});

const DEAF = { mode: "manual", stt: OTHER_EAR, tts: structuredClone(WITH_JAPANESE) } as const;

test("a voice chosen on Speaks leaves a language that nothing hears as it is: no listening model is chosen or fetched for it", async () => {
  const p = await open({ states: PARAKEET_ONLY, voice: structuredClone(DEAF) });
  expect(note(p.speaks(), "moves")).toBe("");
  await press(p, p.speaks(), "voice kokoro-en");
  expect(p.voice()).toMatchObject({ stt: OTHER_EAR, tts: { languages: { en: "kokoro-en", ja: "macos-say" } } });
  expect(p.voice().listen).toBeUndefined();
});

test("a model chosen on Listens says that Engine downloads the one for the language it does not know, or that you do where Engine can't", async () => {
  const states = { ...PARAKEET_ONLY, "parakeet-tdt-0.6b-v3": here(2510) };
  const can = await open({ states, voice: structuredClone(DEAF) });
  expect(note(can.listens(), "moves")).toBe("If the model you choose does not know Japanese, Engine will download Whisper large-v3-turbo, 1.6 GB, and will not hear it until then.");
  closePages();
  const cannot = await open({ states, view: { canDownload: false }, voice: structuredClone(DEAF) });
  expect(note(cannot.listens(), "moves")).toBe("If the model you choose does not know Japanese, Engine will not hear it until you download Whisper large-v3-turbo.");
  closePages();
  const going = await open({ states: { ...states, [EAR]: { state: "downloading", bytes: 1e6 } }, voice: structuredClone(DEAF) });
  expect(note(going.listens(), "moves")).toBe("If the model you choose does not know Japanese, Engine will not hear it until Whisper large-v3-turbo has downloaded.");
});

test("on Easy, when only the way to Cloud starts a download, the page tells the two ways apart", async () => {
  const p = await open({ services: [NORTH], states: { [EAR]: here(1615), pokka: here(497), "kokoro-en": here(345) }, voice: { mode: "easy", stt: OTHER_EAR, cloud: { services: ["north"], hear: { service: "north" } } } });
  expect(note(p.speaks(), "moves")).toContain("After you choose a voice on this Mac: Engine will not hear you until you download Engine Parakeet. After you choose a service: Engine will download Engine Parakeet, 1.3 GB, and will not hear you until then.");
});

test("a download that another choice broke off goes on by itself once a press needs the model again, and the page says so", async () => {
  const states = { [EAR]: here(1615), pokka: here(497), "kokoro-en": here(345) };
  const voice = { mode: "easy", stt: EAR, listen: { en: OTHER_EAR }, tts: structuredClone(WITH_JAPANESE) } as const;
  const stays = await open({ states, voice: structuredClone(voice) });
  expect(note(stays.speaks(), "moves")).toContain("until you download Engine Parakeet");
  closePages();
  const goesOn = await open({ states: { ...states, [OTHER_EAR]: { state: "missing", bytes: 0, isCutShort: true } }, voice: structuredClone(voice) });
  expect(note(goesOn.speaks(), "moves")).toContain("Engine will download Engine Parakeet, 1.3 GB, and will not hear English until then.");
});

test("leaving Easy with no voice saved for English keeps an older default voice, and the page says so", async () => {
  const p = await open({ voice: { mode: "easy", tts: { default: "kokoro-en", languages: {} } } });
  expect(note(p.listens(), "moves")).toEndWith("Voice moves to Manual. English will speak with Kokoro again.");
  await press(p, p.listens(), `voice ${OTHER_EAR}`);
  expect(p.voice()).toMatchObject({ mode: "manual", tts: { languages: { en: "kokoro-en" } } });
});

test("leaving Easy, a language the older pick does not know keeps what heard it, and both pages say so", async () => {
  const p = await open({ states: { ...PARAKEET_ONLY, [EAR]: here(1615) }, voice: { mode: "easy", stt: OTHER_EAR, tts: structuredClone(WITH_JAPANESE) } });
  expect(note(p.listens(), "moves")).toContain("If the model you choose does not know Japanese, Whisper large-v3-turbo keeps hearing it.");
  expect(note(p.speaks(), "moves")).toEndWith("Engine Parakeet will hear English again.");
  await press(p, p.listens(), `voice ${OTHER_EAR}`);
  expect(p.voice()).toMatchObject({ mode: "manual", stt: EAR, listen: { en: OTHER_EAR } });
  expect(rows(p.listens())).toEqual([[`voice ${OTHER_EAR}`, "In use"], [`voice ${EAR}`, "In use for Japanese"]]);
});

test("a chosen service that is not in Engine's list stays on both pages with the problem", async () => {
  const cloud = { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } };
  for (const services of [[], [QUIET]]) {
    const p = await open({ services, voice: { mode: "cloud", cloud } });
    for (const [page, item] of [[p.listens(), "service north"], [p.speaks(), "service north v1"]] as const) {
      const row = page.querySelector<HTMLElement>(`[data-item="${item}"]`);
      expect([row?.getAttribute("aria-pressed"), row?.querySelector(".ds-press-sub")?.textContent]).toEqual(["true", "Chosen. Not in this Engine version"]);
      page.querySelector<HTMLElement>('[name="fix north"]')?.click();
    }
    expect(p.fixed()).toEqual(["speech:north", "speech:north"]);
    closePages();
  }
  const down = await open({ isDown: true, voice: { mode: "cloud", cloud } });
  expect(down.listens().querySelector('[data-item="service north"] .ds-press-sub')?.textContent).toBe("Chosen. Services not read yet");
});

test("why a delete was refused stays on the model's row on Listens and Get more voice models until the next action on it", async () => {
  let isRefused = true;
  const p = await open({ answer: (path) => (isRefused && path.endsWith("/remove") ? json(409, { error: "busy", detail: "The model is still speaking." }) : undefined) });
  const said = (page: HTMLElement): string[] => [...page.querySelectorAll('.error:not([hidden])')].map((x) => x.textContent ?? "");
  await p.click(`load pick ${OTHER_EAR}`);
  answer("Delete");
  await settle();
  for (const page of [p.listens(), p.library()]) expect(said(page)).toEqual(["The model is still speaking."]);
  p.live.refresh();
  await settle();
  for (const page of [p.listens(), p.library()]) expect(said(page)).toEqual(["The model is still speaking."]);
  expect(p.listens().querySelector('[data-note="failed"]:not([hidden])')?.closest(".v-pick")?.querySelector("[data-item]")?.getAttribute("data-item")).toBe(`voice ${OTHER_EAR}`);
  isRefused = false;
  await p.click(`load model ${OTHER_EAR}`);
  answer("Delete");
  await settle();
  for (const page of [p.listens(), p.library()]) expect(said(page)).toEqual([]);
});
