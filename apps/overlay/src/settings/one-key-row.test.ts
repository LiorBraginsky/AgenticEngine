import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import type { BrowseModels } from "./one-key-row.js";
import { modelsView, NORTH, service, TALKING, viewWith } from "./one-key.test-util.js";
import { openModels, tick } from "./service-page.test-util.js";
import type { ModelState, SettingsView } from "./types.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const json = (status: number, body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

const turned = (value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, turned(v)])) : value;

async function openRow({ browse, view = viewWith(), services = [service()], states = {}, canDownload = true }: { browse?: BrowseModels; view?: SettingsView; services?: VoiceServiceView[]; states?: Record<string, ModelState>; canDownload?: boolean } = {}) {
  const engine = revisioned(view);
  const posts: { path: string; body: unknown }[] = [];
  const answers: { put?: (body: unknown) => Promise<Response> } = {};
  const api = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url: string, init?: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      if (init?.method === "POST") posts.push({ path, body: JSON.parse(String(init.body)) as unknown });
      if (path === "/settings/voice-services") return json(200, { services });
      if (path.startsWith("/settings/voice-models")) return json(init?.method === "POST" ? 202 : 200, { ...modelsView(states), canDownload });
      if (init?.method === "PUT" && answers.put !== undefined) return answers.put(JSON.parse(String(init.body)));
      return engine.fetchFn(url, init);
    },
  };
  const m = await openModels(api, browse === undefined ? {} : { browse });
  closers.push(m.close);
  m.open(NORTH);
  await tick();
  const box = (): HTMLElement => m.root.querySelector<HTMLElement>("[data-one-key]")!;
  const find = (name: string): HTMLElement | undefined => [...box().querySelectorAll<HTMLElement>("[name]"), ...m.root.querySelectorAll<HTMLElement>('[name="toast-undo"]')].find((n) => n.getAttribute("name") === name);
  return {
    engine, posts, answers, box, find, c: m.controller, oneKey: m.oneKey, m,
    text: () => box().textContent,
    said: () => m.root.querySelector('[data-toast] .st-toast-text')?.textContent ?? "",
    why: () => box().querySelector('[data-note="one-key-failed"]')?.textContent,
    sight: () => [...box().querySelectorAll(".sp-before")].map((n) => n.textContent),
    isOn: (part: string): boolean | undefined => (find(`one-key ${part}`) as HTMLInputElement | undefined)?.checked,
    part: (id: string) => box().querySelector<HTMLElement>(`[data-part="${id}"]`),
    short: (id: string) => box().querySelector(`[data-part="${id}"] .field-text > .hint`)?.textContent,
    full: (id: string) => pointsIn(box().querySelector(`[data-part="${id}"]`))[0]?.text,
    points: (id: string) => pointsIn(box().querySelector(`[data-part="${id}"]`)).map((x) => x.text),
    aside: (id: string) => box().querySelector(`[data-part="${id}"] .sp-now`)?.textContent,
    hold() {
      let go = (): void => undefined;
      const wait = new Promise<void>((resolve) => { go = resolve; });
      answers.put = async (body) => {
        await wait;
        return engine.fetchFn("/settings", { method: "PUT", body: JSON.stringify(body), headers: {} });
      };
      return async (): Promise<void> => {
        delete answers.put;
        go();
        await tick();
      };
    },
    gets: () => {
      m.went.length = 0;
      m.card("service").querySelector<HTMLElement>(`[name="sent ${NORTH}"]`)!.click();
      const said = [...m.card("service-data").querySelectorAll(".hint")].map((n) => n.textContent);
      m.open(NORTH);
      return said;
    },
    async press(name: string) {
      const node = find(name);
      if (node === undefined) throw new Error(`no control ${name}`);
      node.focus();
      node.click();
      await tick();
    },
  };
}

async function pick(p: Awaited<ReturnType<typeof openRow>>, name: string, label: string): Promise<void> {
  await p.press(name);
  [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes(label))!.click();
  await tick();
}

const SPEAKS_ON = { mode: "cloud" as const, cloud: { services: ["north"], speak: { service: "north", voice: "v1", name: "Ada" } } };
const MISSING: ModelState = { state: "missing", bytes: 0 };
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

test("the page of a service lists what it can do, each with a switch that shows what is true now", async () => {
  const p = await openRow();
  expect(p.box().querySelector("h2")?.textContent).toBe("What Northwind does for you");
  expect([...p.box().querySelectorAll<HTMLElement>("[data-part] .field-label")].map((n) => n.textContent)).toEqual(["Thinks", "Listens", "Speaks", "Remembers"]);
  expect([...p.box().querySelectorAll<HTMLInputElement>('[role="switch"]')].map((n) => n.checked)).toEqual([false, false, false, false]);
  expect(p.box().querySelectorAll(".ds-disclosure")).toHaveLength(0);
  expect([p.find("toast-undo"), p.said(), p.engine.puts]).toStrictEqual([undefined, "", []]);
});

test("a service that has no voice lists only what it can do", async () => {
  const p = await openRow();
  p.m.open(TALKING.split(":")[0]!);
  await tick();
  expect([...p.box().querySelectorAll<HTMLElement>("[data-part] .field-label")].map((n) => n.textContent)).toEqual(["Thinks", "Remembers"]);
  expect([p.isOn("thinks"), p.isOn("remembers")]).toStrictEqual([true, undefined]);
  expect(p.short("remembers")).toBe("Follows the model that thinks");
});

test("before a press each row says what goes out, who does it now and all that will change", async () => {
  const p = await openRow();
  for (const n of p.box().querySelectorAll<HTMLElement>('[role="switch"]')) {
    expect(document.getElementById(n.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(n.closest("[data-part]")?.querySelector(".field-label")?.textContent ?? "-");
    expect(document.getElementById(n.getAttribute("aria-describedby") ?? "")?.textContent).not.toBe("");
  }
  const now = "claude-sonnet-4-6";
  expect(["thinks", "listens", "speaks", "remembers"].map((id) => [p.short(id), p.aside(id)])).toEqual([
    ["Sends messages, rules and memory", now], ["Sends your voice", "Whisper large-v3-turbo"], ["Sends answers. Ukrainian not listed", "Pokka"], ["Sends talks and facts", now],
  ]);
  expect(p.points("thinks")).toEqual([`North Big instead of ${now}.`, "Memory follows the model that thinks, so North Big remembers too.", "North Big joins My models."]);
  expect(p.points("listens")).toContain("Voice setup moves from Easy to Cloud.");
  expect(p.sight()).toEqual(["Listens and Speaks turn Easy off", "Thinks turns Remembers on too, so talks and facts go to Northwind.", "Any cost goes to your key"]);
  expect(p.gets().some((x) => x.startsWith("With your messages go your rules, what Engine remembers about you"))).toBe(true);
  expect(p.gets().at(-1)).toBe("Northwind keeps recordings for 9 days. Northwind data terms");
  p.m.card("service").querySelector<HTMLElement>(`[name="sent ${NORTH}"]`)!.click();
  p.m.card("service-data").querySelector<HTMLElement>('[name="terms Northwind"]')!.click();
  await tick();
  expect(p.posts.map((x) => x.body)).toEqual([{ url: "https://north.invalid/data" }]);
});

test("one press is one save: the switch keeps the focus, the page says what changed, and Undo puts it back exactly", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  await p.press("one-key listens");
  expect(p.engine.puts.map((x) => x.status)).toEqual([200]);
  expect(p.engine.get()).toMatchObject({ models: before.models, voice: { mode: "cloud", enabled: true, cloud: { hear: { service: "north" } } } });
  expect(p.engine.get().voice.cloud).not.toHaveProperty("speak");
  expect([p.said(), p.isOn("listens"), p.isOn("speaks")]).toEqual(["Northwind listens now.", true, false]);
  expect(document.activeElement).toBe(p.find("one-key listens")!);
  expect(p.aside("listens")).toBe("If off, Whisper large-v3-turbo listens");
  await p.press("toast-undo");
  expect(p.engine.get()).toEqual(before);
  expect([p.said(), p.isOn("listens"), p.find("toast-undo")]).toStrictEqual(["Undone", false, undefined]);
  expect(document.activeElement).toBe(p.find("one-key listens")!);
});

test("a job switched on stays on after the page was left, and the same switch still puts back exactly what was there", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  await p.press("one-key listens");
  p.m.open(TALKING.split(":")[0]!);
  await tick();
  expect(p.find("toast-undo")).toBeUndefined();
  p.m.open(NORTH);
  await tick();
  expect([p.isOn("listens"), p.said(), p.engine.get().voice.cloud?.hear?.service]).toEqual([true, "", "north"]);
  expect(p.find("toast-undo")).toBeUndefined();
  await p.press("one-key listens");
  expect(plain(p.engine.get())).toEqual(plain(before));
});

test("leaving before a slow answer comes saves the press too, and says it on no other page", async () => {
  const p = await openRow();
  const answer = p.hold();
  await p.press("one-key listens");
  p.m.open(TALKING.split(":")[0]!);
  await answer();
  expect([p.engine.get().voice.mode, p.said(), p.find("toast-undo")]).toStrictEqual(["cloud", "", undefined]);
  p.m.open(NORTH);
  await tick();
  expect([p.isOn("listens"), p.said()]).toEqual([true, ""]);
});

test("the same switch takes a job back as well, to what did it before", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  await p.press("one-key thinks");
  expect(p.engine.get().models).toEqual({ brain: "north:big", fast: "north:big", memory: null });
  await p.press("one-key thinks");
  expect(plain(p.engine.get())).toEqual(plain(before));
  expect(p.said()).toBe("claude-sonnet-4-6 thinks and remembers now.");
  await p.press("toast-undo");
  expect(p.engine.get().models.brain).toBe("north:big");
});

test("two quick presses of one switch end as the last one says", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  const answer = p.hold();
  await p.press("one-key listens");
  expect([p.isOn("listens"), p.find("one-key listens")?.getAttribute("aria-busy")]).toEqual([true, "true"]);
  await p.press("one-key listens");
  expect(p.isOn("listens")).toBe(false);
  expect(p.find("toast-undo")).toBeUndefined();
  await answer();
  expect(plain(p.engine.get())).toEqual(plain(before));
  expect([p.isOn("listens"), p.find("one-key listens")?.hasAttribute("aria-busy")]).toEqual([false, false]);
  expect(document.activeElement).toBe(p.find("one-key listens")!);
});

test("three quick presses leave it on, with one save", async () => {
  const p = await openRow();
  const answer = p.hold();
  for (let i = 0; i < 3; i++) await p.press("one-key listens");
  await answer();
  expect([p.isOn("listens"), p.engine.puts.length]).toEqual([true, 1]);
});

test("two switches pressed one after the other are both saved, and the focus stays where the person went", async () => {
  const p = await openRow();
  const answer = p.hold();
  await p.press("one-key listens");
  await p.press("one-key speaks");
  await answer();
  expect(p.engine.get().voice.cloud).toMatchObject({ hear: { service: "north" }, speak: { service: "north", voice: "v1" } });
  expect([p.isOn("listens"), p.isOn("speaks"), p.said()]).toEqual([true, true, "Northwind speaks now."]);
  expect(document.activeElement).toBe(p.find("one-key speaks")!);
});

test("a refused save puts the switch back and says so in its row, with the reason under the switches; the next press works", async () => {
  const p = await openRow();
  p.answers.put = () => json(400, { issues: ["voice.cloud: refused"] });
  const before = structuredClone(p.engine.get());
  await p.press("one-key listens");
  expect([p.engine.get(), p.isOn("listens")]).toEqual([before, false]);
  expect([p.short("listens"), p.box().querySelector('[role="alert"]')?.textContent]).toEqual(["Not saved", "Not saved. voice.cloud: refused"]);
  expect(document.activeElement).toBe(p.find("one-key listens")!);
  delete p.answers.put;
  await p.press("one-key listens");
  expect([p.isOn("listens"), p.why(), p.short("listens")]).toStrictEqual([true, undefined, "Sends your voice"]);
});

test("settings that changed meanwhile elsewhere are left alone, and the row says to look again", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  const theirs = { ...before, voice: { ...before.voice, stt: "parakeet-tdt-0.6b-v3" } };
  p.engine.hooks.beforePut = () => {
    delete p.engine.hooks.beforePut;
    p.engine.set(theirs);
  };
  await p.press("one-key listens");
  expect(p.engine.get()).toEqual(theirs);
  expect([p.isOn("listens"), p.why()]).toEqual([false, "Not saved. These settings changed meanwhile. Look at the list again."]);
});

test("Undo goes away once something it would restore was changed elsewhere", async () => {
  const p = await openRow();
  await p.press("one-key listens");
  const now = structuredClone(p.engine.get());
  p.engine.set({ ...now, voice: { ...now.voice, mode: "easy" } });
  await p.press("toast-undo");
  expect(p.engine.get().voice.mode).toBe("easy");
  expect(p.why()).toContain("Not saved.");
  expect([p.find("toast-undo"), p.isOn("listens")]).toStrictEqual([undefined, false]);
});

test("Thinks is never switched off when nobody else can answer: the page Thinks opens instead", async () => {
  const view = viewWith({}, { models: { brain: "north:big", fast: "north:big", memory: null }, myModels: [{ ref: "north:big", name: "North Big" }] });
  const p = await openRow({ view });
  expect(p.aside("thinks")).toBe("If off, choose another model");
  p.m.went.length = 0;
  await p.press("one-key thinks");
  expect([p.m.went, p.engine.puts]).toEqual([["thinks"], []]);
  p.m.open(NORTH);
  await tick();
  expect(p.isOn("thinks")).toBe(true);
});

test("a model that is not on this Mac is downloaded only after the press that needs it, with its size in sight before", async () => {
  const p = await openRow({ view: viewWith(SPEAKS_ON), states: { pokka: MISSING } });
  expect(p.short("speaks")).toBe("Sends answers. Off downloads 497 MB");
  expect(p.posts).toEqual([]);
  await p.press("one-key speaks");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "pokka" } }]);
  expect(p.said()).toBe("Pokka speaks now.");
  expect(p.box().querySelector("[data-missing]")?.textContent).toContain("Pokka is not on this Mac yet, so the macOS voice speaks");
  expect(p.box().querySelector("[data-missing] button")?.textContent).toBe("Download");
});

test("nothing is asked to download where Engine can't download", async () => {
  const p = await openRow({ view: viewWith(SPEAKS_ON), canDownload: false, states: { pokka: MISSING } });
  await p.press("one-key speaks");
  expect(p.box().querySelector("[data-missing]")).not.toBeNull();
  expect(p.posts).toEqual([]);
});

test("a voice picked for a language saves at once, keeps the focus and can be undone", async () => {
  const p = await openRow({ view: viewWith(SPEAKS_ON) });
  const before = structuredClone(p.engine.get());
  expect(p.find("one-key uk")?.getAttribute("aria-label")).toBe("Speaks Ukrainian: Northwind's voice Ada");
  await pick(p, "one-key uk", "Holos");
  expect(p.engine.get().voice).toMatchObject({ mode: "cloud", tts: { languages: { uk: "holos-uk" } }, cloud: { localLanguages: ["uk"] } });
  expect([p.said(), p.posts]).toEqual(["HolosTTS speaks Ukrainian now.", []]);
  expect(document.activeElement).toBe(p.find("one-key uk")!);
  await p.press("toast-undo");
  expect(p.engine.get()).toEqual(before);
});

test("the list holds what is on this Mac and the voice of Easy; more models open on their own page", async () => {
  const states: Record<string, ModelState> = { "holos-uk": MISSING, pokka: MISSING };
  const asked: string[] = [];
  const p = await openRow({ view: viewWith(SPEAKS_ON), states, browse: (kind) => asked.push(kind) });
  const rows = () => [...document.querySelectorAll<HTMLElement>(".dd-panel[data-open] .dd-option")].map((n) => n.textContent);
  await p.press("one-key uk");
  expect(rows().slice(0, 2)).toEqual(["Northwind's voice AdaWhat Engine says aloud goes to Northwind.", "PokkaDownload 497 MB"]);
  expect(rows().join()).not.toContain("Holos");
  expect(rows().at(-1)).toBe("Browse more models");
  [...document.querySelectorAll<HTMLElement>(".dd-panel[data-open] .dd-option")].at(-1)!.click();
  await tick();
  expect([asked, p.posts, p.engine.puts]).toEqual([["tts"], [], []]);
  states["holos-uk"] = { state: "installed", bytes: 1 };
  p.oneKey.recheck();
  await tick();
  await p.press("one-key uk");
  expect(rows().join()).toContain("Holos");
});

test("a change on this Mac waits while a dropdown is open, and shows once it closes", async () => {
  const states: Record<string, ModelState> = {};
  const p = await openRow({ view: viewWith(SPEAKS_ON), states });
  await p.press("one-key uk");
  const picker = p.find("one-key uk")!;
  states["pokka"] = MISSING;
  p.oneKey.recheck();
  await tick();
  expect(picker.isConnected).toBe(true);
  expect(document.querySelector(".dd-panel[data-open]")).not.toBeNull();
  expect(p.short("speaks")).not.toContain("download");
  picker.click();
  await tick();
  expect(p.short("speaks")).toContain("Off downloads 497 MB");
});

test("the line that says what changed stays the same node, so a screen reader hears it", async () => {
  const p = await openRow();
  const said = p.m.root.querySelector('[data-toast][role="status"]')!;
  const removed: Node[] = [];
  const watch = new window.MutationObserver((all) => { for (const m of all) removed.push(...m.removedNodes); });
  watch.observe(p.m.root, { childList: true, subtree: true });
  closers.push(() => { watch.disconnect(); });
  await p.press("one-key thinks");
  expect([said.textContent, said.isConnected]).toEqual(["Northwind thinks and remembers now.Undo", true]);
  expect(removed.length).toBeGreaterThan(0);
  expect(removed.some((n) => n.contains(said))).toBe(false);
});

test("Undo stays after the key is gone", async () => {
  const view = viewWith();
  const p = await openRow({ view });
  const before = structuredClone(p.engine.get());
  await p.press("one-key listens");
  view.status.keys = view.status.keys.map((k) => (k.provider === NORTH ? { ...k, state: "missing" } : k));
  await p.c.load();
  await tick();
  expect([p.said(), p.find("toast-undo") !== undefined]).toEqual(["Northwind listens now.", true]);
  await p.press("toast-undo");
  expect(p.engine.get()).toEqual(before);
  expect(p.box().hidden).toBe(true);
});

test("a save whose answer was lost counts as saved and can be undone; so does the way back", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  p.answers.put = (body) => {
    p.engine.set(turned(body) as SettingsView["settings"]);
    return Promise.reject(new TypeError("connection reset"));
  };
  await p.press("one-key listens");
  expect([p.why(), p.said(), p.isOn("listens")]).toStrictEqual([undefined, "Northwind listens now.", true]);
  await p.press("toast-undo");
  expect([p.why(), p.said()]).toStrictEqual([undefined, "Undone"]);
  expect(p.engine.get()).toEqual(before);
});

test("after a lost answer, Undo leaves alone what somebody else changed meanwhile", async () => {
  const p = await openRow();
  p.answers.put = (body) => {
    const next = turned(body) as SettingsView["settings"];
    next.voice.stt = "changed-elsewhere";
    p.engine.set(next);
    return Promise.reject(new TypeError("connection reset"));
  };
  await p.press("one-key listens");
  delete p.answers.put;
  await p.press("toast-undo");
  expect([p.engine.get().voice.mode, p.engine.get().voice.stt]).toEqual(["easy", "changed-elsewhere"]);
});

test("a save that never arrived is called not saved, and the switch goes back", async () => {
  const p = await openRow();
  p.answers.put = () => Promise.reject(new TypeError("connection reset"));
  await p.press("one-key listens");
  expect(p.why()).toStartWith("Not saved.");
  expect([p.isOn("listens"), p.find("toast-undo"), p.engine.get().voice.mode]).toStrictEqual([false, undefined, "easy"]);
});

test("while a download runs, the rows it does not change stay where they are, with their explanation open and their focus", async () => {
  const states: Record<string, ModelState> = { pokka: { state: "downloading", bytes: 1e6 } as ModelState };
  const p = await openRow({ states, view: viewWith({ mode: "cloud", cloud: { services: ["north"], hear: { service: "north" } } }) });
  const row = p.part("thinks")!;
  const sign = row.querySelector<HTMLElement>(".ds-tip-sign")!;
  sign.focus();
  sign.click();
  const gone: Node[] = [];
  const watch = new window.MutationObserver((all) => { for (const { removedNodes } of all) gone.push(...removedNodes); });
  watch.observe(p.m.root, { childList: true, subtree: true });
  const before = p.text();
  states["pokka"] = { state: "missing", bytes: 0 };
  p.oneKey.recheck();
  await tick();
  watch.disconnect();
  expect(p.text()).not.toBe(before);
  expect(gone.filter((n) => n.contains(sign)).length).toBe(0);
  expect([p.part("thinks") === row, document.activeElement === sign, sign.getAttribute("aria-expanded")]).toEqual([true, true, "true"]);
  await p.press("one-key thinks");
  expect([p.part("thinks") === row, p.isOn("thinks")]).toEqual([false, true]);
});

test("a failed save is told once, however often a download redraws the page", async () => {
  const states: Record<string, ModelState> = { pokka: { state: "downloading", bytes: 1e6 } as ModelState };
  const p = await openRow({ states, view: viewWith({ mode: "cloud", cloud: { services: ["north"], hear: { service: "north" } } }) });
  p.answers.put = () => json(400, { issues: ["voice.cloud: refused"] });
  await p.press("one-key speaks");
  const alert = p.box().querySelector('[role="alert"]');
  const before = p.text();
  states["pokka"] = { state: "missing", bytes: 0 };
  p.oneKey.recheck();
  await tick();
  expect(p.text()).not.toBe(before);
  expect(alert).not.toBeNull();
  expect(p.box().querySelector('[role="alert"]') === alert).toBe(true);
});

test("when the first save is refused after on and quickly off, the switch is free again and the earlier Undo is back", async () => {
  const p = await openRow();
  await p.press("one-key thinks");
  let refuse = (): void => undefined;
  p.answers.put = () => new Promise((resolve) => { refuse = () => resolve(new Response(JSON.stringify({ issues: ["voice.cloud: refused"] }), { status: 400 })); });
  await p.press("one-key listens");
  await p.press("one-key listens");
  refuse();
  await tick();
  expect([p.isOn("listens"), p.find("one-key listens")?.hasAttribute("aria-busy"), p.said(), p.find("toast-undo")?.textContent]).toEqual([false, false, "Northwind thinks and remembers now.", "Undo"]);
  expect(document.activeElement).toBe(p.find("one-key listens")!);
});

const SOUTH = "model:south";
const HEARS_NORTH = { mode: "cloud" as const, cloud: { services: ["north"], hear: { service: "north" } } };
const southern = service({ id: "south", label: "Southwind", keyProvider: SOUTH });
function withSouth(voice: Partial<SettingsView["settings"]["voice"]> = {}, more: Partial<SettingsView["settings"]> = {}): SettingsView {
  const view = viewWith(voice, more);
  view.catalog.providers.push({ vendor: "south", label: "Southwind", name: "Southwind", connection: "api-key", keyProvider: SOUTH, suggestedModels: ["big"], modelNames: { big: "South Big" } });
  view.status.keys.push({ name: "SOUTH", label: "Southwind", provider: SOUTH, setCommand: "", state: "present" });
  return view;
}
async function flip(p: Awaited<ReturnType<typeof openRow>>, provider: string, part: string): Promise<void> {
  p.m.open(provider);
  await tick();
  await p.press(`one-key ${part}`);
}

test("Listens switched off at two services one after the other ends on this Mac, and never returns to one that was switched off", async () => {
  const p = await openRow({ view: withSouth(HEARS_NORTH), services: [service(), southern] });
  const hears = (): string | undefined => p.engine.get().voice.cloud?.hear?.service;
  await flip(p, SOUTH, "listens");
  await flip(p, SOUTH, "listens");
  expect(hears()).toBe("north");
  p.m.open(NORTH);
  await tick();
  expect(p.aside("listens")).toBe("If off, Whisper large-v3-turbo listens");
  await p.press("one-key listens");
  expect([hears(), p.isOn("listens"), p.said()]).toStrictEqual([undefined, false, "Whisper large-v3-turbo listens now."]);
});

test("a service that gave the job up to another one, not switched off, gets it back from that one", async () => {
  const p = await openRow({ view: withSouth(HEARS_NORTH), services: [service(), southern] });
  await flip(p, SOUTH, "listens");
  await flip(p, NORTH, "listens");
  await p.press("one-key speaks");
  await p.press("one-key listens");
  expect(p.engine.get().voice.cloud?.hear?.service).toBe("south");
});

test("Remembers and Thinks don't go back to a service that was switched off either", async () => {
  const p = await openRow({ view: withSouth(), services: [service(), southern] });
  for (const provider of [NORTH, SOUTH, SOUTH, NORTH]) await flip(p, provider, "remembers");
  expect(p.engine.get().models.memory).toBeNull();
  for (const provider of [NORTH, SOUTH, SOUTH, NORTH]) await flip(p, provider, "thinks");
  expect(p.engine.get().models.brain ?? TALKING).toBe(TALKING);
});

test("Thinks opens its page when every other model belongs to a service that was switched off", async () => {
  const mine = [{ ref: "north:big", name: "North Big" }, { ref: "south:big", name: "South Big" }];
  const p = await openRow({ view: withSouth({}, { models: { brain: "north:big", fast: "north:big", memory: "north:big" }, myModels: mine }), services: [service(), southern] });
  await flip(p, NORTH, "thinks");
  expect(p.engine.get().models.brain).toBe("south:big");
  await flip(p, SOUTH, "thinks");
  expect([p.engine.get().models.brain, p.m.went.at(-1)]).toEqual(["south:big", "thinks"]);
});

test.each([{}, { agent: "mock" as const }])("Thinks says before the press that Remembers goes on with it", async (more) => {
  const p = await openRow({ view: viewWith({}, more) });
  expect(p.sight()).toContain("Thinks turns Remembers on too, so talks and facts go to Northwind.");
  await p.press("one-key thinks");
  expect(p.said()).toBe("Northwind thinks and remembers now.");
  closers.splice(0).forEach((close) => close());
  const picked = await openRow({ view: viewWith({}, { models: { brain: null, fast: null, memory: TALKING } }) });
  expect(picked.sight().join()).not.toContain("Remembers");
});

test.each(["easy", "manual"] as const)("a job taken back never takes another one given since: %s with an older choice, by the switch and by Undo", async (mode) => {
  const start = () => withSouth({ mode, cloud: { services: ["north", "south"], hear: { service: "north" } } });
  const p = await openRow({ view: start(), services: [service(), southern] });
  await flip(p, NORTH, "listens");
  await flip(p, SOUTH, "speaks");
  p.m.open(NORTH);
  await tick();
  expect([p.isOn("listens"), p.find("toast-undo") === undefined]).toEqual([true, true]);
  expect(p.full("listens")).toBe("Whisper large-v3-turbo on this Mac instead of Northwind.");
  await p.press("one-key listens");
  expect(p.engine.get().voice).toMatchObject({ mode: "cloud", cloud: { speak: { service: "south" } } });
  expect([p.engine.get().voice.cloud?.hear, p.said()]).toStrictEqual([undefined, "Whisper large-v3-turbo listens now."]);
});

test("a job taken back with Undo does not return to that service later", async () => {
  const p = await openRow({ view: withSouth({ ...HEARS_NORTH, cloud: { ...HEARS_NORTH.cloud, services: ["north", "south"] } }), services: [service(), southern] });
  await flip(p, SOUTH, "listens");
  await p.press("toast-undo");
  expect(p.engine.get().voice.cloud?.hear?.service).toBe("north");
  await flip(p, NORTH, "listens");
  expect(p.engine.get().voice.cloud?.hear).toBeUndefined();
});

test("new rows and lines come under the switches, so a second press lands on the same switch", async () => {
  const p = await openRow();
  const switches = () => [...p.box().querySelectorAll<HTMLElement>("[data-part]")].map((n) => n.dataset["part"]);
  const before = switches();
  await p.press("one-key speaks");
  expect(switches()).toEqual([...before, "uk"]);
  const rows = [...p.box().children];
  expect(rows.findIndex((n) => n.querySelector("[data-part]") !== null)).toBe(1);
  expect([p.box().textContent.includes("Northwind speaks now."), p.said()]).toEqual([false, "Northwind speaks now."]);
});

test("a switch that was turned off is still a switch and turns on again by pressing it, without Undo", async () => {
  const mine = [{ ref: "north:big", name: "North Big" }, { ref: TALKING, name: "Sonnet" }];
  const p = await openRow({ view: viewWith({}, { models: { brain: "north:big", fast: "north:big", memory: "north:big" }, myModels: mine }) });
  const before = structuredClone(p.engine.get().models);
  await p.press("one-key remembers");
  expect([p.isOn("remembers"), p.engine.get().models.memory]).toEqual([false, TALKING]);
  await p.press("one-key remembers");
  expect([p.isOn("remembers"), p.engine.get().models]).toEqual([true, before]);
});

test("Speaks with a voice chosen by hand, of a service that suggests none, turns off and on again with that voice", async () => {
  const bare = service({ starter: undefined });
  const cloud = { services: [bare.id], speak: { service: bare.id, voice: "v9", name: "Nina" } };
  const p = await openRow({ services: [bare], view: viewWith({ mode: "cloud", cloud }) });
  expect(p.isOn("speaks")).toBe(true);
  await p.press("one-key speaks");
  expect(p.isOn("speaks")).toBe(false);
  await p.press("one-key speaks");
  expect([p.isOn("speaks"), p.engine.get().voice.cloud?.speak]).toMatchObject([true, { service: bare.id, voice: "v9" }]);
});

test("a press on Undo while something is saving, twice on one Undo too, is no fault and takes back nothing else", async () => {
  const p = await openRow();
  await p.press("one-key listens");
  const answer = p.hold();
  await p.press("one-key thinks");
  await p.press("toast-undo");
  await answer();
  await tick();
  expect([p.isOn("listens"), p.isOn("thinks"), p.said(), p.why()]).toStrictEqual([true, true, "Northwind thinks and remembers now.", undefined]);
  const undo = p.find("toast-undo")!;
  undo.click();
  undo.click();
  await tick();
  expect([p.isOn("listens"), p.isOn("thinks"), p.said(), p.why()]).toStrictEqual([true, false, "Undone", undefined]);
});
