import { afterEach, expect, test } from "bun:test";
import { VOICE_SERVICE_REASONS, type VoiceServiceView } from "@agentic/contracts";
import { closePages, HELPER, json, openVoice, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";
import { createPlayer, REASON_WORDS, type Sound } from "./player.js";

afterEach(closePages);

const service = (id: string, label: string, more: Partial<VoiceServiceView> = {}): VoiceServiceView => ({ id, label, hears: true, speaks: true, listsVoices: true, key: "missing", connected: false, ...more });
const NORTH = service("north", "Northwind", { key: "present", connected: true, keyPage: "https://north.invalid/keys" });
const LARK = service("lark", "Larkspur", { speaks: false, listsVoices: false, keyPage: "http://lark.invalid/keys", note: "7 languages" });
const OWN = service("own", "Custom provider", { listsVoices: false, custom: true });
const VOICES = { reachable: true as const, voices: [{ id: "v1", name: "Ada", note: "warm", sample: true }, { id: "v2", name: "Bruno", sample: false }] };

const here = (mb: number) => ({ state: "installed" as const, bytes: mb * 1e6 });
const HERE = { "whisper-large-v3-turbo": here(1615), pokka: here(497) };

const open = (o: OpenOptions = {}) => openVoice({ services: [NORTH, LARK, OWN], voices: VOICES, ...o, voice: { mode: "cloud", ...o.voice } });
const row = (p: VoicePageUnderTest, id: string) => p.main().querySelector<HTMLElement>(`[data-service="${id}"]`)!;
const hint = (p: VoicePageUnderTest, id: string) => p.main().querySelector(`.field[data-setting="${id}"] .hint`)?.textContent;
const setupSays = (p: VoicePageUnderTest) => [".field-label", ".hint"].map((x) => p.main().querySelector(`.v-setup ${x}`)?.textContent);
const item = (page: HTMLElement, id: string): HTMLElement => page.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
const press = async (p: VoicePageUnderTest, page: HTMLElement, id: string): Promise<void> => {
  item(page, id).click();
  await settle();
  await p.c.flush();
  await settle();
};
const speaksOpen = async (p: VoicePageUnderTest): Promise<void> => {
  p.live.opened("speaks");
  await settle();
};
const doors = (p: VoicePageUnderTest) => [...p.main().querySelectorAll<HTMLElement>("[data-service]")].map((n) => [n.dataset["item"], n.querySelector(".ds-press-title")?.textContent, n.querySelector(".ds-press-sub")?.textContent]);

test("Cloud has no key form: it lists the connected services, each leads to its page in Models, and one link connects another", async () => {
  const p = await open({ services: [NORTH, { ...LARK, key: "present" }, { ...OWN, label: "Mine" }], voice: { cloud: { services: ["lark", "gone"] } } });
  expect(doors(p)).toEqual([["speech:lark", "Larkspur", "Listens"], ["speech:gone", "gone", "Not in this Engine version"]]);
  expect(p.main().querySelectorAll('input[type="password"], form')).toHaveLength(0);
  await p.click("service lark");
  await p.click("service gone");
  await p.click("connect-service");
  expect(p.fixed()).toEqual(["speech:lark", "speech:gone", "connect"]);
});

test("a service that also thinks is connected by its key alone, as in Models, and choosing it makes Engine use it", async () => {
  const grok = { ...NORTH, keyProvider: "anthropic" };
  const p = await open({ services: [grok, LARK] });
  expect(doors(p)).toEqual([["anthropic", "Northwind", "Listens and speaks"]]);
  await press(p, p.listens(), "service north");
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" } });
});

test("Cloud appears once the engine offers a service, changes nothing until something is picked, and says that no service is chosen", async () => {
  const p = await openVoice({ services: [NORTH] });
  expect([...p.main().querySelectorAll<HTMLInputElement>('input[name="voice-mode"]')].map((i) => i.value)).toEqual(["easy", "manual", "cloud"]);
  await p.pick("voice-mode", "cloud");
  expect(p.voice()).toMatchObject({ mode: "cloud", stt: "whisper-large-v3-turbo" });
  expect(p.voice()).not.toHaveProperty("cloud");
  expect(setupSays(p)).toEqual(["No service is chosen yet", "Connect a service below"]);
});

test("choosing who hears and who speaks says to whom the voice and the text go, before and after", async () => {
  const p = await open({ states: HERE, voice: { cloud: { services: ["north"] } } });
  expect(setupSays(p)).toEqual(["No service is chosen yet", "Choose one in Listens or Speaks"]);
  await speaksOpen(p);
  expect(item(p.listens(), "service north").textContent).toContain("Your voice goes to Northwind");
  await press(p, p.listens(), "service north");
  expect(setupSays(p)).toEqual(["Northwind hears you", "Your voice goes to Northwind"]);
  expect(p.speaks().querySelector('[data-note="sends north"]')?.textContent).toBe("Sends Engine's answers");
  await press(p, p.speaks(), "service north v1");
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } });
  expect(setupSays(p)).toEqual(["Northwind hears you and speaks", "Your voice and answers go there"]);
  await press(p, p.listens(), "voice whisper-large-v3-turbo");
  expect(setupSays(p)).toEqual(["Northwind speaks", "Engine's answers go to Northwind"]);
  await press(p, p.speaks(), "voice pokka");
  expect(p.voice().cloud).toEqual({ services: ["north"] });
});

test("voices are searched by name in the service, and Listen stands only where a free sample exists", async () => {
  const p = await open({ voice: { cloud: { services: ["north"] } } });
  await speaksOpen(p);
  expect([p.has("listen Ada"), p.has("listen Bruno")]).toEqual([true, false]);
  await p.type("find-voice", "ad a");
  await p.tick();
  expect(p.gets.at(-1)).toBe("/settings/voice-services/voices?service=north&q=ad+a");
  const field = document.activeElement as HTMLInputElement;
  expect([field.getAttribute("aria-label"), field.value]).toEqual(["Find a voice", "ad a"]);
  p.live.left();
  await speaksOpen(p);
  expect([p.gets.at(-1), (p.named("find-voice") as HTMLInputElement).value]).toEqual(["/settings/voice-services/voices?service=north&q=", ""]);
});

test("a search that a service could not answer chooses no voice and keeps the words typed", async () => {
  for (const news of [{ reachable: false, reason: "offline" }, { voices: [] }]) {
    const answer = { ...VOICES };
    const p = await open({ voice: { cloud: { services: ["north"] } }, voices: answer });
    await speaksOpen(p);
    Object.assign(answer, news);
    await p.type("find-voice", "zzz");
    await p.tick();
    await p.c.flush();
    expect((p.named("find-voice") as HTMLInputElement).value).toBe("zzz");
    expect(p.speaks().querySelector('[data-note="voices north"]')?.textContent).not.toBe("");
    expect(p.voice().cloud?.speak).toBeUndefined();
    closePages();
  }
});

test("more voices that could not be loaded can be asked for again from the same place, and nothing is chosen", async () => {
  const answer = { ...VOICES, next: "2" };
  const speak = { service: "north", voice: "v2", name: "Bruno" };
  const p = await open({ voice: { cloud: { services: ["north"], speak } }, voices: answer });
  await speaksOpen(p);
  Object.assign(answer, { reachable: false, reason: "offline" });
  for (let i = 0; i < 2; i++) {
    const asked = p.gets.length;
    await p.click("more north");
    expect(p.gets.slice(asked)).toEqual(["/settings/voice-services/voices?service=north&q=&cursor=2"]);
    expect(p.speaks().textContent).toContain(REASON_WORDS.offline);
  }
  await p.c.flush();
  expect(p.voice().cloud?.speak).toEqual(speak);
});

test("a service that does not answer says why in the list of voices", async () => {
  for (const reason of VOICE_SERVICE_REASONS) {
    const p = await open({ voice: { cloud: { services: ["north"] } }, voices: { reachable: false, reason } });
    await speaksOpen(p);
    expect(p.speaks().textContent).toContain(REASON_WORDS[reason]);
    closePages();
  }
  expect(new Set(Object.values(REASON_WORDS)).size).toBe(VOICE_SERVICE_REASONS.length);
});

test("with a service that hears, the small files Engine still needs are offered on Voice and on Listens", async () => {
  const states = { pokka: { state: "installed", bytes: 1 }, [HELPER.id]: { state: "missing", bytes: 0 } } as const;
  const cloud = { services: ["north"], hear: { service: "north" } };
  const p = await open({ voice: { cloud }, states });
  expect(p.main().querySelector('[data-of="needed"]')?.closest(".field")?.textContent).toContain("10 MB, free");
  for (const name of ["load needed", "load missing stt"]) await p.click(name);
  expect(p.posts).toEqual([1, 2].map(() => ({ path: "/settings/voice-models/download", body: { model: HELPER.id } })));
  closePages();
  const ready = await open({ voice: { cloud }, states: { pokka: states.pokka } });
  expect(ready.load("needed")).toBeNull();
  closePages();
  const picking = await open({ voice: { cloud: { services: ["north"] } }, states });
  await press(picking, picking.listens(), "service north");
  expect(picking.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: HELPER.id } }]);
});

test("Listen keeps the keyboard while the sample loads, and leaving the page stops it", async () => {
  const p = await open({ voice: { cloud: { services: ["north"] } }, sample: { ok: true, type: "audio/wav", audio: "AAAA" } });
  await speaksOpen(p);
  p.named("listen Ada").focus();
  p.named("listen Ada").click();
  expect([p.named("listen Ada").textContent, document.activeElement]).toEqual(["Loading…", p.named("listen Ada")]);
  p.live.hush();
  await settle();
  expect(p.named("listen Ada").textContent).toBe("Listen");
});

test("a sample plays, a second press stops it, and a new one replaces it", async () => {
  const sounds: (Sound & { src: string; on: boolean })[] = [];
  const player = createPlayer({
    api: { fetchFn: async () => json(200, { ok: true, type: "audio/wav", audio: "AAAA" }), baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 },
    onChange: () => undefined,
    sound: (src) => {
      const s = { src, on: false, onended: null, play: async () => { s.on = true; }, pause: () => { s.on = false; } };
      sounds.push(s);
      return s;
    },
  });
  const one = { service: "north", voice: "v1" };
  const two = { service: "north", voice: "v2" };
  player.press(one);
  await settle();
  expect([sounds[0]!.src, sounds[0]!.on, player.state(one).at]).toEqual(["data:audio/wav;base64,AAAA", true, "playing"]);
  player.press(two);
  await settle();
  expect([sounds[0]!.on, sounds[1]!.on, player.state(one).at, player.state(two).at]).toEqual([false, true, "idle", "playing"]);
  player.press(two);
  expect([sounds[1]!.on, player.state(two).at]).toEqual([false, "idle"]);
});

test("while a service speaks, the speed row says that the service may keep its own speed", async () => {
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } };
  const p = await open({ states: HERE, voice: { cloud } });
  expect(hint(p, "speaking-speed")).toBe("Northwind may keep its own speed");
  await press(p, p.speaks(), "voice pokka");
  expect(hint(p, "speaking-speed")).toBe("For every voice");
  const manual = await open({ voice: { mode: "manual", cloud } });
  expect(hint(manual, "speaking-speed")).toBe("For every voice");
});

test("a service that failed in a language outside the table says why, and Try again sends its id", async () => {
  const f = { lang: "de", model: "speech:north", label: "Northwind", fallback: "macos-say", why: "it could not be reached", during: "speaking" as const, trying: false };
  const p = await open({ voice: { cloud: { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } } }, view: { fallbacks: [f] } });
  const slot = p.main().querySelector<HTMLElement>('[data-fallback="de"]')!;
  expect(slot.textContent).toContain("Northwind could not be reached.");
  slot.querySelector("button")!.click();
  await settle();
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "speech:north" } }]);
});

test("in Cloud with the voice of this Mac, its own voices can be chosen, and every listening model it needs is asked for", async () => {
  const p = await open({ voice: { listen: { en: "parakeet-tdt-0.6b-v3" }, tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } } });
  expect(p.has("menu voice-language speaks pokka")).toBe(true);
  await p.click("load missing stt");
  expect(p.posts.map((x) => x.body)).toEqual([{ model: "whisper-large-v3-turbo" }, { model: "parakeet-tdt-0.6b-v3" }]);
});

test("news about services, voices and samples leaves the words typed and the keyboard in the search for a voice", async () => {
  const services = [NORTH, LARK];
  const p = await open({ services, voice: { cloud: { services: ["north", "own"], speak: { service: "north", voice: "v1", name: "Ada" } } } });
  await speaksOpen(p);
  expect(item(p.speaks(), "service north v1").getAttribute("aria-pressed")).toBe("true");
  await p.type("find-voice", "ada");
  await p.tick();
  services.push(OWN);
  p.live.refresh();
  await settle();
  expect(row(p, "own").textContent).toContain("Custom provider");
  expect([document.activeElement, (p.named("find-voice") as HTMLInputElement).value, p.gets.filter((g) => g.includes("/voices?")).at(-1)]).toEqual([p.named("find-voice"), "ada", "/settings/voice-services/voices?service=north&q=ada"]);
});

test("voices are awaited, asked for page by page, and each service says where the text goes and why it has none", async () => {
  const quiet = service("quiet", "Fernsound", { listsVoices: false, key: "present" });
  const custom = { baseUrl: "https://voice.invalid/v1", speakModel: "mouth-1", voice: "own-1" };
  const p = await open({ services: [NORTH, quiet, OWN], voices: { ...VOICES, next: "2" }, voice: { cloud: { services: ["north", "quiet", "own"], custom } } });
  p.live.opened("speaks");
  expect(p.speaks().textContent).toContain("Loading voices…");
  await settle();
  const voices = (): (string | undefined)[] => [...p.speaks().querySelectorAll<HTMLElement>('[data-item^="service "]')].map((n) => n.dataset["item"]);
  expect(voices()).toEqual(["service north v1", "service north v2", "service own own-1"]);
  for (const id of ["north", "quiet", "own"]) expect(p.speaks().querySelector(`[data-note="sends ${id}"]`)?.textContent).toBe("Sends Engine's answers");
  expect(p.speaks().textContent).toContain("Fernsound does not list its voices.");
  p.named("more north").click();
  expect([p.named("more north").textContent, (p.named("more north") as HTMLButtonElement).disabled]).toEqual(["Loading…", true]);
  await settle();
  expect(p.gets.at(-1)).toBe("/settings/voice-services/voices?service=north&q=&cursor=2");
  expect(voices()).toEqual(["service north v1", "service north v2", "service north v1", "service north v2", "service own own-1"]);
});

test("a language the service does not list says so and is spoken by its voice; a local voice can be picked and taken back", async () => {
  const starter = { id: "v1", name: "Ada", languages: ["en", "pl"] };
  const speak = { service: "north", voice: "v1", name: "Ada" };
  const p = await open({ services: [{ ...NORTH, starter }], voice: { tts: { default: "macos-say", languages: { en: "pokka", pl: "pokka", uk: "pokka" } }, cloud: { services: ["north"], speak } } });
  const line = () => p.speaks().querySelector('[data-tile="cloud-speak uk"]')?.closest(".field")?.querySelector(".hint")?.textContent;
  expect([...p.speaks().querySelectorAll<HTMLElement>('[data-tile^="cloud-speak "]')].map((n) => n.dataset["tile"])).toEqual(["cloud-speak uk"]);
  expect(p.speaks().querySelector('[data-tile="cloud-speak uk"] .v-state')?.textContent).toBe("Northwind");
  expect(line()).toBe("Not listed. Its voice speaks it");
  await p.choose("cloud-speak uk", "zonos3-mini");
  expect(p.voice()).toMatchObject({ tts: { languages: { pl: "pokka", uk: "zonos3-mini" } }, cloud: { speak, localLanguages: ["uk"] } });
  expect(line()).toBe("Not listed. This Mac speaks it");
  await p.choose("cloud-speak uk", "service");
  expect(p.voice().cloud).toEqual({ services: ["north"], speak });
});

test("a language kept on this Mac is forgotten when the language is removed", async () => {
  const p = await open({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } }, cloud: { services: ["north"], localLanguages: ["uk"] } } });
  p.languages().querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["north"] });
});

test("the voice settings beside a service name the local model and only the languages it still speaks", async () => {
  const speak = { service: "north", voice: "v1", name: "Ada" };
  const p = await open({ voice: { tts: { default: "macos-say", languages: { en: "pokka", pl: "pokka", uk: "pokka" } }, cloud: { services: ["north"], speak, localLanguages: ["uk"] } } });
  const hints = [...p.speaks().querySelectorAll<HTMLElement>('.field[data-setting="voice-sound"]')].filter((n) => n.textContent.startsWith("Voice")).map((n) => n.querySelector(".hint")?.textContent);
  expect(hints).not.toEqual([]);
  for (const text of hints) expect(text).toStartWith("Pokka");
  expect(hints.join()).not.toMatch(/English|Polish/);
});

test("the sizes in a language's list follow what is on this Mac by now", async () => {
  const starter = { id: "v1", name: "Ada", languages: ["en"] };
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } };
  const p = await open({ services: [{ ...NORTH, starter }], voice: { tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } }, cloud } });
  await p.click("menu cloud-speak uk");
  expect(p.pickRow("pokka").textContent).toContain("497 MB");
  await p.click("menu cloud-speak uk");
  p.set({ pokka: { state: "installed", bytes: 1 } });
  p.live.refresh();
  await settle();
  await p.click("menu cloud-speak uk");
  expect(p.pickRow("pokka").textContent).not.toContain("497 MB");
});

test("a service that names no languages is offered for a kept one without a promise that it knows it", async () => {
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" }, localLanguages: ["uk" as const] };
  const p = await open({ voice: { tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } }, cloud } });
  await p.click("menu cloud-speak uk");
  expect(p.pickRow("service").textContent).toContain("Northwind speaks it if this voice knows the language.");
});

test("Speaks marks a voice only for the languages it still speaks beside a service; in Manual it speaks them all", async () => {
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" }, localLanguages: ["uk" as const] };
  const tts = { default: "macos-say", languages: { en: "pokka", pl: "pokka", uk: "pokka" } };
  const o: OpenOptions = { states: { pokka: { state: "installed", bytes: 1 } } };
  const mark = (p: VoicePageUnderTest) => p.speaks().querySelector('[data-item="voice pokka"]')?.parentElement?.querySelector(".v-used")?.textContent;
  const beside = await open({ ...o, voice: { tts, cloud } });
  expect(mark(beside)).toBe("In use for Ukrainian");
  closePages();
  const manual = await open({ ...o, voice: { mode: "manual", tts, cloud } });
  expect(mark(manual)).toBe("In use");
});
