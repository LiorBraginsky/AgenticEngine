import { afterEach, expect, test } from "bun:test";
import { pressKey } from "../../ui/dropdown/dropdown.test-util.js";
import { VOICE_SERVICE_REASONS, type VoiceServiceView } from "@agentic/contracts";
import { closePages, HELPER, json, openVoice, picks, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";
import { createPlayer, REASON_WORDS, type Sound } from "./player.js";

afterEach(closePages);

const service = (id: string, label: string, more: Partial<VoiceServiceView> = {}): VoiceServiceView => ({ id, label, hears: true, speaks: true, listsVoices: true, key: "missing", connected: false, ...more });
const NORTH = service("north", "Northwind", { key: "present", connected: true, keyPage: "https://north.invalid/keys" });
const LARK = service("lark", "Larkspur", { speaks: false, listsVoices: false, keyPage: "http://lark.invalid/keys", note: "7 languages" });
const OWN = service("own", "Custom provider", { listsVoices: false, custom: true });
const VOICES = { reachable: true as const, voices: [{ id: "v1", name: "Ada", note: "warm", sample: true }, { id: "v2", name: "Bruno", sample: false }] };

const open = (o: OpenOptions = {}) => openVoice({ services: [NORTH, LARK, OWN], voices: VOICES, ...o, voice: { mode: "cloud", ...o.voice } });
const row = (p: VoicePageUnderTest, id: string) => p.main().querySelector<HTMLElement>(`[data-service="${id}"]`)!;
const hint = (p: VoicePageUnderTest, id: string) => p.main().querySelector(`.field[data-setting="${id}"] .hint`)?.textContent;
const save = async (p: VoicePageUnderTest) => {
  row(p, "lark").querySelector("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  row(p, "own").querySelector("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  await p.c.flush();
  await settle();
};

test("Cloud appears once the engine offers a service, and changes nothing until something is picked", async () => {
  const p = await openVoice({ services: [NORTH] });
  expect([...p.main().querySelectorAll<HTMLInputElement>('input[name="voice-mode"]')].map((i) => i.value)).toEqual(["easy", "manual", "cloud"]);
  await p.pick("voice-mode", "cloud");
  expect(p.voice()).toMatchObject({ mode: "cloud", stt: "whisper-large-v3-turbo" });
  expect(p.voice()).not.toHaveProperty("cloud");
  expect(hint(p, "listens-with")).toBe("Your voice stays on this Mac.");
  expect(hint(p, "speaks-with")).toBe("Answers are spoken on this Mac.");
});

test("connecting with a key already in the Keychain needs no typing and sends nothing by itself", async () => {
  const p = await open();
  expect(row(p, "north").textContent).toContain("Hears and speaks");
  expect(row(p, "lark").textContent).toContain("Hears only. 7 languages");
  await p.click("service north");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["north"] });
  expect(row(p, "north").textContent).toContain("Connected. The key stays in your Keychain if you disconnect.");
  expect(p.posts).toEqual([]);
});

test("a service says what it does with your data before you connect it, next to what it can do", async () => {
  const terms = { text: "Larkspur keeps recordings for 9 days.", at: "https://lark.invalid/data" };
  const p = await open({ services: [{ ...LARK, note: "Knows 7 languages.", terms }, { ...NORTH, connected: false, terms: { ...terms, text: "Northwind keeps nothing." } }] });
  expect(p.named("service lark").textContent).toBe("Connect");
  expect(row(p, "lark").querySelector(".hint")?.textContent).toBe("Hears only. Knows 7 languages. Larkspur keeps recordings for 9 days.");
  expect(row(p, "north").querySelector(".hint")?.textContent).toBe("Hears and speaks. Northwind keeps nothing.");
});

test("a pasted key goes to the Keychain route only, and the form says before saving what will leave the Mac", async () => {
  const p = await open();
  await p.click("service lark");
  expect(document.activeElement).toBe(p.named("service-key"));
  expect((p.named("service-key") as HTMLInputElement).type).toBe("password");
  expect(row(p, "lark").querySelector('[data-note="leaves-mac"]')?.textContent).toBe("Nothing leaves this Mac yet. When you pick Larkspur above, your voice goes to Larkspur.");
  expect(row(p, "lark").textContent).toContain("Engine keeps the key in the macOS Keychain.");
  expect(row(p, "lark").textContent).not.toContain("Get a key");
  await save(p);
  expect(row(p, "lark").querySelector('[data-note="connect"]')?.textContent).toBe("Paste the key first.");
  await p.type("service-key", "pasted words");
  await save(p);
  expect(p.posts).toEqual([{ path: "/settings/key", body: { provider: "speech:lark", value: "pasted words" } }]);
  expect(p.voice().cloud).toEqual({ services: ["lark"] });
  expect(JSON.stringify(p.voice())).not.toContain("pasted words");
  expect(p.has("service-key")).toBe(false);
});

test("a key the Keychain did not take is said in the form and nothing is connected", async () => {
  const p = await open({ answer: (path) => (path === "/settings/key" ? json(422, { detail: "the Keychain is locked" }) : undefined) });
  await p.click("service lark");
  await p.type("service-key", "pasted words");
  await save(p);
  expect(row(p, "lark").querySelector('[data-note="connect"]')?.textContent).toBe("Not saved: the Keychain is locked");
  expect(p.voice()).not.toHaveProperty("cloud");
});

test("a key page is a link only when it starts with https", async () => {
  const p = await open({ services: [{ ...NORTH, key: "missing" }] });
  await p.click("service north");
  expect([...row(p, "north").querySelectorAll("button")].map((b) => b.textContent)).toContain("Get a key");
});

test("choosing who hears and who speaks says to whom the voice and the text go, before and after", async () => {
  const p = await open({ voice: { cloud: { services: ["north"] } } });
  await p.click("menu cloud-hear");
  expect(p.pickRow("north").textContent).toContain("Your voice goes to Northwind.");
  await p.click("pick north");
  await p.click("menu cloud-speak");
  expect(p.openList()?.querySelector(".dd-group-name")?.textContent).toBe("The text of answers goes to Northwind.");
  await p.click("pick north v1");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } });
  expect(hint(p, "listens-with")).toBe("Your voice goes to Northwind.");
  expect(p.main().textContent).not.toContain("press the button on its card");
  expect(hint(p, "speaks-with")).toBe("The text of answers goes to Northwind.");
  await p.choose("cloud-speak", "local");
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" } });
});

test("voices are searched by name in the service, and Listen stands only where a free sample exists", async () => {
  const p = await open({ voice: { cloud: { services: ["north"] } } });
  await p.click("menu cloud-speak");
  expect([p.has("listen Ada"), p.has("listen Bruno")]).toEqual([true, false]);
  await p.find("ad a");
  await p.tick();
  expect(p.gets.at(-1)).toBe("/settings/voice-services/voices?service=north&q=ad+a");
  const field = document.activeElement as HTMLInputElement;
  expect([field.getAttribute("aria-label"), field.value]).toEqual(["Find a voice", "ad a"]);
});

test("Enter after a search that a service could not answer does not choose a voice, there or of another provider", async () => {
  const custom = { baseUrl: "https://voice.invalid/v1", speakModel: "mouth-1", voice: "own-1" };
  for (const news of [{ reachable: false, reason: "offline" }, { voices: [] }]) {
    const answer = { ...VOICES };
    const p = await open({ services: [NORTH, OWN], voice: { cloud: { services: ["north", "own"], custom } }, voices: answer });
    await p.click("menu cloud-speak");
    Object.assign(answer, news);
    await p.find("zzz");
    await p.tick();
    await p.key("Enter");
    await p.c.flush();
    expect(p.openList()).not.toBeNull();
    expect(p.voice().cloud?.speak).toBeUndefined();
    closePages();
  }
});

test("more voices that could not be loaded can be asked for again from the same place, and nothing is chosen", async () => {
  const answer = { ...VOICES, next: "2" };
  const speak = { service: "north", voice: "v2", name: "Bruno" };
  const p = await open({ services: [NORTH, OWN], voice: { cloud: { services: ["north", "own"], speak, custom: { baseUrl: "https://voice.invalid/v1", speakModel: "mouth-1", voice: "own-1" } } }, voices: answer });
  await p.click("menu cloud-speak");
  await p.key("ArrowDown");
  Object.assign(answer, { reachable: false, reason: "offline" });
  for (let i = 0; i < 2; i++) {
    const asked = p.gets.length;
    await p.key("Enter");
    expect(p.gets.slice(asked)).toEqual(["/settings/voice-services/voices?service=north&q=&cursor=2"]);
    expect(p.openList()?.textContent).toContain(REASON_WORDS.offline);
  }
  await p.c.flush();
  expect(p.voice().cloud?.speak).toEqual(speak);
});

test("a service that does not answer says why in the list of voices", async () => {
  for (const reason of VOICE_SERVICE_REASONS) {
    const p = await open({ voice: { cloud: { services: ["north"] } }, voices: { reachable: false, reason } });
    await p.click("menu cloud-speak");
    expect(p.openList()?.textContent).toContain(REASON_WORDS[reason]);
    closePages();
  }
  expect(new Set(Object.values(REASON_WORDS)).size).toBe(VOICE_SERVICE_REASONS.length);
});

test("a key that is wrong is replaced in its row, without disconnecting", async () => {
  const p = await open({ voice: { cloud: { services: ["north"], hear: { service: "north" } } } });
  expect(p.has("change lark")).toBe(false);
  await p.click("change north");
  expect(document.activeElement).toBe(p.named("service-key"));
  expect(row(p, "north").querySelector('[data-note="leaves-mac"]')).toBeNull();
  await p.type("service-key", "pasted words");
  row(p, "north").querySelector("form")?.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  await p.c.flush();
  expect(p.posts).toEqual([{ path: "/settings/key", body: { provider: "speech:north", value: "pasted words" } }]);
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" } });
  expect(p.has("service-key")).toBe(false);
});

test("with a service that hears, the small files Engine still needs are offered in the same place", async () => {
  const p = await open({ voice: { cloud: { services: ["north"], hear: { service: "north" } } }, states: { [HELPER.id]: { state: "missing", bytes: 0 } } });
  expect(p.load("cloud-hear-helpers")?.textContent).toBe("Download 10 MB");
  await p.click("load cloud-hear-helpers");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: HELPER.id } }]);
  closePages();
  const ready = await open({ voice: { cloud: { services: ["north"], hear: { service: "north" } } } });
  expect(ready.load("cloud-hear-helpers")).toBeNull();
  closePages();
  const picking = await open({ voice: { cloud: { services: ["north"] } }, states: { [HELPER.id]: { state: "missing", bytes: 0 } } });
  await picking.choose("cloud-hear", "north");
  expect(picking.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: HELPER.id } }]);
});

test("Listen keeps the keyboard while the sample loads, and leaving the page stops it", async () => {
  const p = await open({ voice: { cloud: { services: ["north"] } }, sample: { ok: true, type: "audio/wav", audio: "AAAA" } });
  await p.click("menu cloud-speak");
  const field = document.activeElement;
  await p.key("Home");
  await p.key("ArrowRight");
  expect(p.atKeyboard()).toBe("Listen");
  pressKey("Enter");
  expect([p.named("listen Ada").textContent, p.atKeyboard(), document.activeElement]).toEqual(["Loading…", "Loading…", field]);
  p.live.hush();
  await settle();
  expect(p.named("listen Ada").textContent).toBe("Listen");
});

test("disconnecting stops using the service everywhere and leaves the others and the key alone", async () => {
  const p = await open({ voice: { cloud: { services: ["north", "lark"], hear: { service: "lark" }, speak: { service: "north", voice: "v1", name: "Ada" } } }, services: [NORTH, { ...LARK, key: "present" }] });
  await p.click("service north");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["lark"], hear: { service: "lark" } });
  await p.click("service lark");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: [] });
  expect(p.posts).toEqual([]);
});

test("a custom provider needs an https address and a model, and is saved with both", async () => {
  const p = await open();
  await p.click("service own");
  await p.type("service-address", "http://voice.invalid/v1");
  await p.type("service-key", "pasted words");
  await save(p);
  expect(row(p, "own").querySelector('[data-note="connect"]')?.textContent).toBe("The address must start with https://.");
  await p.type("service-address", "https://voice.invalid/v1");
  await save(p);
  expect(row(p, "own").querySelector('[data-note="connect"]')?.textContent).toBe("Write a model that hears you or a model that speaks.");
  await p.type("service-hear-model", "ear-1");
  await save(p);
  expect(p.voice().cloud).toEqual({ services: ["own"], custom: { baseUrl: "https://voice.invalid/v1", hearModel: "ear-1" } });
  expect(p.posts).toEqual([{ path: "/settings/key", body: { provider: "speech:own", value: "pasted words" } }]);
  await p.click("menu cloud-hear");
  expect(picks(p)).toContain("own");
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

test("the note of a service is the engine's own, also for a custom provider", async () => {
  const p = await open({ services: [{ ...LARK, note: "Needs its own key." }, { ...OWN, note: "Any server with the common speech address." }] });
  expect(row(p, "lark").querySelector(".hint")?.textContent).toBe("Hears only. Needs its own key.");
  expect(row(p, "own").querySelector(".hint")?.textContent).toBe("Hears and speaks. Any server with the common speech address.");
});

test("a custom server without a key is connected and the page says it has none", async () => {
  const p = await open();
  await p.click("service own");
  await p.type("service-address", "https://voice.invalid/v1");
  await p.type("service-hear-model", "ear-1");
  await save(p);
  expect(p.posts).toEqual([]);
  expect(p.voice().cloud).toEqual({ services: ["own"], custom: { baseUrl: "https://voice.invalid/v1", hearModel: "ear-1" } });
  expect(row(p, "own").textContent).toContain("Connected without a key.");
});

test("a server on this Mac gets no key, and localhost is asked for as the address the engine takes", async () => {
  const p = await open();
  const said = () => row(p, "own").querySelector('[data-note="connect"]')?.textContent;
  await p.click("service own");
  await p.type("service-address", "http://localhost:9000/v1");
  await p.type("service-hear-model", "ear-1");
  await save(p);
  expect(said()).toBe("For a server on this Mac write 127.0.0.1 instead of localhost.");
  await p.type("service-address", "http://127.0.0.1:9000/v1");
  await p.type("service-key", "pasted words");
  await save(p);
  expect(said()).toBe("A server on this Mac gets no key. Leave the key empty.");
  await p.type("service-key", "");
  await save(p);
  expect(p.posts).toEqual([]);
  expect(row(p, "own").textContent).toContain("Connected. It runs on this Mac and gets no key.");
});

test("an address the engine refuses is not kept, and the key is not sent to the old address", async () => {
  const cloud = { services: [], custom: { baseUrl: "https://old.invalid/v1", hearModel: "ear-1" } };
  const p = await open({ voice: { cloud }, refuseSave: (voice) => voice.cloud?.custom?.baseUrl.includes("?") === true });
  await p.click("service own");
  await p.type("service-address", "https://new.invalid/v1?x=1");
  await p.type("service-key", "pasted words");
  await save(p);
  expect(row(p, "own").querySelector('[data-note="connect"]')?.textContent).toBe("Not saved: Engine did not take this address.");
  expect(p.posts).toEqual([]);
  expect(p.c.draft()?.voice.cloud).toEqual(cloud);
  expect(p.c.unsaved()).toBe(false);
});

test("while a service speaks, the speed row says that the service may keep its own speed", async () => {
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } };
  const p = await open({ voice: { cloud } });
  expect(hint(p, "speaking-speed")).toBe("For every voice. Northwind may keep its own speed in some languages.");
  await p.choose("cloud-speak", "local");
  expect(hint(p, "speaking-speed")).toBe("For every voice.");
  const manual = await open({ voice: { mode: "manual", cloud } });
  expect(hint(manual, "speaking-speed")).toBe("For every voice.");
});

test("a service that failed in a language outside the table says why, and Try again sends its id", async () => {
  const f = { lang: "de", model: "speech:north", label: "Northwind", fallback: "macos-say", why: "it could not be reached", during: "speaking" as const, trying: false };
  const p = await open({ voice: { cloud: { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } } }, view: { fallbacks: [f] } });
  const slot = p.main().querySelector<HTMLElement>('[data-fallback="de"]')!;
  expect(slot.textContent).toContain("Northwind stopped while speaking (it could not be reached).");
  slot.querySelector("button")!.click();
  await settle();
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "speech:north" } }]);
});

test("in Cloud with the voice of this Mac, its own voices can be chosen, and every listening model it needs is asked for", async () => {
  const p = await open({ voice: { listen: { en: "parakeet-tdt-0.6b-v3" }, tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } } } });
  expect(p.has("menu voice-language cloud pokka")).toBe(true);
  await p.click("load cloud-hear");
  expect(p.posts.map((x) => x.body)).toEqual([{ model: "whisper-large-v3-turbo" }, { model: "parakeet-tdt-0.6b-v3" }]);
});

test("news about services, voices and samples leaves the open list of voices open, with the words typed and the keyboard in it", async () => {
  const services = [NORTH, LARK];
  const p = await open({ services, voice: { cloud: { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } } } });
  await p.click("menu cloud-speak");
  const list = p.openList();
  const field = document.activeElement;
  expect(p.pickRow("north v1").getAttribute("aria-selected")).toBe("true");
  await p.find("ada");
  await p.tick();
  services.push(OWN);
  p.live.refresh();
  await settle();
  expect(p.main().querySelector('[data-service="own"]')).not.toBeNull();
  expect([p.openList(), document.activeElement, (field as HTMLInputElement).value]).toEqual([list, field, "ada"]);
  await p.key("Escape");
  expect([p.openList(), document.activeElement]).toEqual([null, p.named("menu cloud-speak")]);
});

test("voices are awaited, asked for page by page, and each service says where the text goes and why it has none", async () => {
  const quiet = service("quiet", "Fernsound", { listsVoices: false, key: "present" });
  const custom = { baseUrl: "https://voice.invalid/v1", speakModel: "mouth-1", voice: "own-1" };
  const p = await open({ services: [NORTH, quiet, OWN], voices: { ...VOICES, next: "2" }, voice: { cloud: { services: ["north", "quiet", "own"], custom } } });
  p.named("menu cloud-speak").click();
  expect(p.openList()?.textContent).toContain("Loading voices…");
  await settle();
  expect(picks(p)).toEqual(["north v1", "north v2", "more north", "own own-1", "local"]);
  expect([...(p.openList()?.querySelectorAll(".dd-group-name") ?? [])].map((n) => n.textContent)).toEqual(["Northwind", "Fernsound", "Custom provider"].map((x) => `The text of answers goes to ${x}.`));
  expect(p.openList()?.textContent).toContain("Fernsound does not list its voices.");
  p.pickRow("more north").click();
  expect([p.pickRow("more north").textContent, p.pickRow("more north").getAttribute("aria-disabled")]).toEqual(["Loading…", "true"]);
  await settle();
  expect(p.gets.at(-1)).toBe("/settings/voice-services/voices?service=north&q=&cursor=2");
  expect(picks(p)).toEqual(["north v1", "north v2", "north v1", "north v2", "more north", "own own-1", "local"]);
});

test("a language the service does not list says so and is spoken by its voice; a local voice can be picked and taken back", async () => {
  const starter = { id: "v1", name: "Ada", languages: ["en", "pl"] };
  const speak = { service: "north", voice: "v1", name: "Ada" };
  const p = await open({ services: [{ ...NORTH, starter }], voice: { tts: { default: "macos-say", languages: { en: "pokka", pl: "pokka", uk: "pokka" } }, cloud: { services: ["north"], speak } } });
  const line = () => p.main().querySelector('[data-tile="cloud-speak uk"]')?.closest(".field")?.querySelector(".hint")?.textContent;
  expect([...p.main().querySelectorAll<HTMLElement>('[data-tile^="cloud-speak "]')].map((n) => n.dataset["tile"])).toEqual(["cloud-speak uk"]);
  expect(p.main().querySelector('[data-tile="cloud-speak uk"] .v-state')?.textContent).toBe("Northwind");
  expect(line()).toBe("Northwind doesn't list this language. Its voice speaks it anyway. If it sounds bad, pick a voice on this Mac.");
  await p.choose("cloud-speak uk", "holos-uk");
  expect(p.voice()).toMatchObject({ tts: { languages: { pl: "pokka", uk: "holos-uk" } }, cloud: { speak, localLanguages: ["uk"] } });
  expect(line()).toBe("Northwind doesn't list this language. A voice on this Mac speaks it.");
  await p.choose("cloud-speak uk", "service");
  expect(p.voice().cloud).toEqual({ services: ["north"], speak });
});

test("a language kept on this Mac is forgotten when the language is removed", async () => {
  const p = await open({ voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "pokka", uk: "pokka" } }, cloud: { services: ["north"], localLanguages: ["uk"] } } });
  p.main().querySelector<HTMLElement>('[data-remove-voice="uk"]')!.click();
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["north"] });
});

test("the voice settings beside a service name the local model and only the languages it still speaks", async () => {
  const speak = { service: "north", voice: "v1", name: "Ada" };
  const p = await open({ voice: { tts: { default: "macos-say", languages: { en: "pokka", pl: "pokka", uk: "pokka" } }, cloud: { services: ["north"], speak, localLanguages: ["uk"] } } });
  const hints = [...p.main().querySelectorAll<HTMLElement>('.field[data-setting="speaks-with"]')].filter((n) => n.textContent.startsWith("Voice")).map((n) => n.querySelector(".hint")?.textContent);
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

test("the list of voice models names only the languages a model still speaks beside a service; Manual counts them all", async () => {
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" }, localLanguages: ["uk" as const] };
  const tts = { default: "macos-say", languages: { en: "pokka", pl: "pokka", uk: "pokka" } };
  const o: OpenOptions = { states: { pokka: { state: "installed", bytes: 1 } }, view: { inUse: ["pokka"] } };
  const beside = await open({ ...o, voice: { tts, cloud } });
  await beside.pick("voice-library", "tts");
  expect(beside.library().textContent).toContain("In use: Ukrainian");
  expect(beside.library().textContent).not.toContain("In use: English");
  closePages();
  const manual = await open({ ...o, voice: { mode: "manual", tts, cloud } });
  await manual.pick("voice-library", "tts");
  expect(manual.library().textContent).toContain("In use: English, Polish and Ukrainian");
});
