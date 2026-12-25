import { afterEach, expect, test } from "bun:test";
import { VOICE_SERVICE_REASONS, type VoiceServiceView } from "@agentic/contracts";
import { closePages, json, openVoice, settle, type OpenOptions, type VoicePageUnderTest } from "./voice-page.test-util.js";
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
  expect(row(p, "lark").textContent).toContain("Hears only (7 languages)");
  await p.click("service north");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["north"] });
  expect(row(p, "north").textContent).toContain("Connected. The key stays in your Keychain if you disconnect.");
  expect(p.posts).toEqual([]);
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
  expect(p.main().querySelector('[data-pick="north"]')?.textContent).toContain("Your voice goes to Northwind.");
  await p.click("pick north");
  await p.click("menu cloud-speak");
  expect(p.main().querySelector('[data-note="text-leaves"]')?.textContent).toBe("The text of answers goes to Northwind.");
  await p.click("pick north v1");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } });
  expect(hint(p, "listens-with")).toBe("Your voice goes to Northwind.");
  expect(hint(p, "speaks-with")).toBe("The text of answers goes to Northwind.");
  await p.choose("cloud-speak", "local");
  expect(p.voice().cloud).toEqual({ services: ["north"], hear: { service: "north" } });
});

test("voices are searched by name in the service, and Listen stands only where a free sample exists", async () => {
  const p = await open({ voice: { cloud: { services: ["north"] } } });
  await p.click("menu cloud-speak");
  expect([p.has("listen Ada"), p.has("listen Bruno")]).toEqual([true, false]);
  await p.type("find-voice", "ad a");
  await p.tick();
  expect(p.gets.at(-1)).toBe("/settings/voice-services/voices?service=north&q=ad+a");
  expect((p.named("find-voice") as HTMLInputElement).value).toBe("ad a");
  expect(document.activeElement).toBe(p.named("find-voice"));
});

test("a service that does not answer says why in the list of voices", async () => {
  for (const reason of VOICE_SERVICE_REASONS) {
    const p = await open({ voice: { cloud: { services: ["north"] } }, voices: { reachable: false, reason } });
    await p.click("menu cloud-speak");
    expect(p.main().querySelector("[data-popover]")?.textContent).toContain(REASON_WORDS[reason]);
    closePages();
  }
  expect(new Set(Object.values(REASON_WORDS)).size).toBe(VOICE_SERVICE_REASONS.length);
});

test("disconnecting stops using the service everywhere and leaves the others and the key alone", async () => {
  const p = await open({ voice: { cloud: { services: ["north", "lark"], hear: { service: "lark" }, speak: { service: "north", voice: "v1", name: "Ada" } } }, services: [NORTH, { ...LARK, key: "present" }] });
  await p.click("service north");
  await p.c.flush();
  expect(p.voice().cloud).toEqual({ services: ["lark"], hear: { service: "lark" } });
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
  expect(p.has("pick own")).toBe(true);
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
