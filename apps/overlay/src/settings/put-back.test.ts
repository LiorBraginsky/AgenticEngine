import { afterEach, expect, test } from "bun:test";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { modelsView, NORTH, service, TALKING, viewWith } from "./one-key.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { EngineSettings, ModelState, SettingsView } from "./types.js";
import { useModel } from "./voice/pick.js";

const SOUTH = "model:south";
const SOUTHERN = service({ id: "south", label: "Southwind", keyProvider: SOUTH, starter: { id: "s1", name: "Sol", languages: ["en"] } });
const BACK = "one-key-put-back";
const UNDO = "toast-undo";

let open: ModelsHarness | undefined;
afterEach(() => { open?.close(); open = undefined; });

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const json = (body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body)));

function two(voice: Partial<EngineSettings["voice"]> = {}, more: Partial<EngineSettings> = {}): SettingsView {
  const view = viewWith(voice, more);
  view.catalog.providers.push({ vendor: "south", label: "Southwind", name: "Southwind", connection: "api-key", keyProvider: SOUTH, suggestedModels: ["big"], modelNames: { big: "South Big" } });
  view.status.keys.push({ name: "SOUTH", label: "Southwind", provider: SOUTH, setCommand: "", state: "present" });
  return view;
}

async function start(view = two(), states: Record<string, ModelState> = {}) {
  const engine = revisioned(view);
  const downloads: unknown[] = [];
  const m = await openModels({
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url: string, init?: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      if (path === "/settings/voice-services") return json({ services: [service(), SOUTHERN] });
      if (path === "/settings/voice-models/download") downloads.push(JSON.parse(String(init?.body)));
      return path.startsWith("/settings/voice-models") ? json(modelsView(states)) : engine.fetchFn(url, init);
    },
  });
  open = m;
  const box = (): HTMLElement => m.root.querySelector<HTMLElement>("[data-one-key]")!;
  const find = (name: string): HTMLElement | null => (name === UNDO ? m.root : box()).querySelector<HTMLElement>(`[name="${name}"]`);
  const row = (): HTMLElement | null => find(BACK)?.closest<HTMLElement>(".field") ?? null;
  const go = async (provider: string): Promise<void> => {
    m.open(provider);
    await tick();
  };
  await go(NORTH);
  return {
    engine, downloads, find, go, controller: m.controller,
    press: async (...names: string[]): Promise<void> => {
      for (const name of names) {
        find(name)!.click();
        await tick();
      }
    },
    job: (...parts: string[]): string[] => parts.map((p) => `one-key ${p}`),
    short: () => row()?.querySelector(".hint")?.textContent,
    facts: () => pointsIn(row()).map((x) => x.text),
    sight: () => [...box().querySelectorAll(".sp-before")].map((n) => n.textContent),
    said: () => m.root.querySelector('[data-toast] .st-toast-text')?.textContent ?? "",
    elsewhere: async (edit: (s: EngineSettings) => void): Promise<void> => {
      const now = structuredClone(engine.get());
      edit(now);
      engine.set(now);
      await m.controller.load();
      await tick();
    },
  };
}

test("after several presses one button puts back all they changed, says it before, and has its own Undo", async () => {
  const p = await start();
  const before = structuredClone(p.engine.get());
  expect(p.find(BACK)).toBeNull();
  await p.press(...p.job("thinks"));
  expect([p.find(UNDO) === null, p.find(BACK) === null]).toEqual([false, true]);
  await p.press(...p.job("listens", "speaks"));
  await p.go(SOUTH);
  expect(p.find(BACK)).toBeNull();
  await p.go(NORTH);
  const tried = structuredClone(p.engine.get());
  expect(p.short()).toBe("All four jobs go back");
  expect(p.facts()).toEqual([
    "Claude-sonnet-4-6 instead of North Big.", "Whisper large-v3-turbo on this Mac instead of Northwind.", "Pokka on this Mac instead of Northwind.", "Claude-sonnet-4-6 instead of North Big.",
    "Voice setup moves from Cloud to Easy.", "Memory follows the model that thinks, so claude-sonnet-4-6 remembers too.", "North Big leaves My models.",
  ]);
  const saves = p.engine.puts.length;
  await p.press(BACK);
  expect([plain(p.engine.get()), p.engine.puts.length]).toEqual([plain(before), saves + 1]);
  expect([p.said(), p.find(BACK) === null, document.activeElement === p.find("one-key thinks")]).toEqual(["All four jobs are back.", true, true]);
  await p.press(UNDO);
  expect(plain(p.engine.get())).toEqual(plain(tried));
  await p.press(BACK);
  expect(plain(p.engine.get())).toEqual(plain(before));
});

test("Undo takes back the last press, Put back all of them, and only one of the two stands where they would do the same", async () => {
  const p = await start();
  const before = structuredClone(p.engine.get());
  await p.press(...p.job("listens", "speaks"));
  expect([p.find(UNDO) !== null, p.short()]).toEqual([true, "Listens and Speaks go back"]);
  await p.press(UNDO);
  expect([p.engine.get().voice.cloud?.hear?.service, p.find(UNDO), p.short()]).toStrictEqual(["north", null, "Listens goes back"]);
  await p.press(BACK);
  expect(plain(p.engine.get())).toEqual(plain(before));
});

test("a job given to another service since stays there, and the page says so before the press", async () => {
  const p = await start();
  const memory = p.engine.get().models;
  await p.press(...p.job("listens", "speaks", "remembers"));
  await p.go(SOUTH);
  await p.press(...p.job("speaks"));
  await p.go(NORTH);
  expect([p.short(), p.sight().includes("Put back leaves Speaks as now.")]).toEqual(["Listens and Remembers go back", true]);
  await p.press(BACK);
  expect(p.engine.get()).toMatchObject({ models: memory, voice: { mode: "cloud", cloud: { speak: { service: "south" } } } });
  expect([p.engine.get().voice.cloud?.hear, p.said(), p.find(BACK)]).toStrictEqual([undefined, "Listens and Remembers are back.", null]);
});

test("a switch pressed here after another service took a job does not take that job away", async () => {
  const p = await start();
  await p.press(...p.job("listens", "speaks"));
  await p.go(SOUTH);
  await p.press(...p.job("speaks"));
  await p.go(NORTH);
  await p.press(...p.job("listens", "listens", "remembers"));
  await p.press(BACK);
  expect(p.engine.get().voice).toMatchObject({ mode: "cloud", cloud: { speak: { service: "south" } } });
  expect(p.engine.get().voice.cloud?.hear).toBeUndefined();
});

test("a model, a mark and a language added since are kept", async () => {
  const p = await start();
  await p.press(...p.job("thinks", "listens", "speaks"));
  await p.elsewhere((s) => {
    s.myModels = [...(s.myModels ?? []).map((m) => (m.ref === "north:big" ? { ...m, tasks: false as const } : m)), { ref: "south:big", name: "South Big" }];
    s.voice.tts.languages.pl = "pokka";
  });
  expect([p.short(), p.sight().includes("Put back keeps what was changed since.")]).toEqual(["All four jobs go back", true]);
  await p.press(BACK);
  const { models, myModels, voice } = p.engine.get();
  expect([models.brain ?? TALKING, voice.cloud?.hear, voice.cloud?.speak, voice.tts.languages.pl]).toStrictEqual([TALKING, undefined, undefined, "pokka"]);
  expect(myModels?.filter((m) => m.ref !== TALKING)).toEqual([{ ref: "north:big", name: "North Big", tasks: false }, { ref: "south:big", name: "South Big" }]);
});

test("nothing goes back to a model that can't answer any more", async () => {
  const view = two({}, { models: { brain: "south:big", fast: "south:big", memory: null }, myModels: [{ ref: "south:big", name: "South Big" }, { ref: TALKING, name: "Sonnet" }] });
  const p = await start(view);
  await p.press(...p.job("listens", "thinks"));
  view.status.keys.find((k) => k.provider === SOUTH)!.state = "missing";
  await p.elsewhere(() => undefined);
  await p.press(BACK);
  expect([p.engine.get().models.brain, p.engine.get().voice.mode]).toEqual(["north:big", "easy"]);
});

test("a voice picked for a language here goes back with the rest, in the words of that language", async () => {
  const cloud = { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } };
  const p = await start(two({ mode: "cloud", cloud }));
  const before = structuredClone(p.engine.get());
  await p.press("one-key uk");
  [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes("Holos"))!.click();
  await tick();
  await p.press(...p.job("remembers"));
  expect([p.short(), p.facts().includes("Northwind's voice Ada instead of HolosTTS.")]).toEqual(["Speaks and Remembers go back", true]);
  expect(p.facts()).toContain("Its setting goes back to Same as talking.");
  await p.press(BACK);
  expect(plain(p.engine.get())).toEqual(plain(before));
});

test("what was there but is no longer on this Mac is said with its size before the press, and downloaded only by it", async () => {
  const p = await start(two(), { pokka: { state: "missing", bytes: 0 } });
  await p.press(...p.job("listens", "speaks"));
  expect([p.sight().some((t) => t.startsWith("Engine will download 497 MB")), p.downloads]).toEqual([true, []]);
  await p.press(BACK);
  expect(p.downloads).toEqual([{ model: "pokka" }]);
});

test("the way back is there after the key is gone, and a press after a change elsewhere changes nothing but says so", async () => {
  const view = two();
  const p = await start(view);
  const before = structuredClone(p.engine.get());
  await p.press(...p.job("listens", "speaks"));
  const theirs = { ...p.engine.get(), models: { ...p.engine.get().models, memory: "south:big" } };
  p.engine.set(structuredClone(theirs));
  await p.press(BACK);
  expect([p.engine.get(), p.find("one-key listens") !== null]).toEqual([theirs, true]);
  expect(open!.root.querySelector('[data-note="one-key-failed"]')?.textContent).toContain("These settings changed meanwhile.");
  await p.elsewhere((s) => { s.models.memory = before.models.memory; });
  view.status.keys.find((k) => k.provider === NORTH)!.state = "missing";
  await p.elsewhere(() => undefined);
  expect(p.find("one-key listens")).toBeNull();
  await p.press(BACK);
  expect(plain(p.engine.get())).toEqual(plain(before));
});

const KOKORO = { id: "kokoro-en", stage: "tts", languages: ["en"] } as const;
const OLD_TABLE = { default: "macos-say", languages: { en: "pokka", uk: "holos-uk" } } as const;

test("from Easy, a voice picked since on the page Speaks stays, no other voice is touched, and the page says Easy does not come back", async () => {
  for (const job of ["listens", "speaks"]) {
    const p = await start(two({ tts: structuredClone(OLD_TABLE) }));
    await p.press(...p.job(job, "remembers"));
    await p.elsewhere((s) => useModel(s.voice, KOKORO));
    expect(p.sight()).toContain("Voice setup will be Manual, not Easy, so the models you picked since stay.");
    expect(p.facts()).toContain("Voice setup moves from Cloud to Manual.");
    await p.press(BACK);
    const { voice } = p.engine.get();
    expect([voice.tts.languages, voice.mode, voice.cloud?.hear, voice.cloud?.speak, p.find(BACK)]).toStrictEqual([{ en: "kokoro-en", uk: "holos-uk" }, "manual", undefined, undefined, null]);
    open?.close();
  }
});

test("a job is not given back to a model that lost its key: it stays where it works, and the page says why", async () => {
  const view = two({}, { models: { brain: "south:big", fast: "south:big", memory: null }, myModels: [{ ref: "south:big", name: "South Big" }, { ref: TALKING, name: "Sonnet" }] });
  const p = await start(view);
  await p.press(...p.job("listens", "remembers"));
  view.status.keys.find((k) => k.provider === SOUTH)!.state = "missing";
  await p.elsewhere(() => undefined);
  expect([p.short(), p.sight().includes("Remembers can't go back: South Big can't do it, it has no key.")]).toEqual(["Listens goes back", true]);
  await p.press(BACK);
  expect([p.engine.get().models.memory, p.engine.get().voice.mode, p.said()]).toEqual(["north:big", "easy", "Listens is back."]);
});

test("a language kept on this Mac here keeps the voice picked for it since on the page Speaks", async () => {
  const cloud = { services: ["south"], speak: { service: "south", voice: "s1", name: "Sol" } };
  const p = await start(two({ mode: "cloud", cloud }));
  await p.press(...p.job("speaks"), "one-key uk");
  [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes("Pokka"))!.click();
  await tick();
  await p.elsewhere((s) => useModel(s.voice, { id: "holos-uk", stage: "tts", languages: ["uk"] }));
  await p.press(BACK);
  const { voice } = p.engine.get();
  expect([voice.cloud, voice.tts.languages]).toEqual([{ ...cloud, localLanguages: ["uk"] }, { en: "pokka", uk: "holos-uk" }]);
});
