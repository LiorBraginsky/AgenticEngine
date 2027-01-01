import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import type { BrowseModels } from "./one-key-row.js";
import { EARS_ONLY, modelsView, NORTH, service, TALKING, viewWith } from "./one-key.test-util.js";
import { openModels, tick } from "./service-page.test-util.js";
import type { ModelState, SettingsView } from "./types.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const json = (status: number, body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

const turned = (value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, turned(v)])) : value;

const ON_OFFER = "Your messages, your voice and what Engine says aloud will go to Northwind and are paid with your key.";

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
  const find = (name: string): HTMLElement | undefined => [...box().querySelectorAll<HTMLElement>("[name]")].find((n) => n.getAttribute("name") === name);
  return {
    engine, posts, answers, box, find, c: m.controller, oneKey: m.oneKey, m,
    text: () => box().textContent,
    line: () => box().querySelector('[data-note="sent"]')?.textContent,
    part: (id: string) => box().querySelector<HTMLElement>(`[data-part="${id}"]`),
    short: (id: string) => box().querySelector(`[data-part="${id}"] .field-text > .hint`)?.textContent,
    full: (id: string) => pointsIn(box().querySelector(`[data-part="${id}"]`))[0]?.text,
    moves: () => pointsIn(box().querySelector('[data-note="moves"]')).map((x) => x.text),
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

async function pickPokka(p: Awaited<ReturnType<typeof openRow>>): Promise<void> {
  await p.press("one-key uk");
  [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes("Pokka"))!.click();
  await tick();
}

test("the page of a service lists what it can do, all of it at once; turning a part on or off saves nothing", async () => {
  const p = await openRow();
  expect(p.box().querySelector("h2")?.textContent).toBe("What Northwind does for you");
  expect([...p.box().querySelectorAll<HTMLElement>("[data-part] .field-label")].map((n) => n.textContent)).toEqual(["Thinks", "Listens", "Speaks", "Ukrainian", "Remembers"]);
  expect([...p.box().querySelectorAll<HTMLInputElement>('[role="switch"]')].map((n) => n.checked)).toEqual([true, true, true, false]);
  expect(p.box().querySelectorAll(".ds-disclosure")).toHaveLength(0);
  await p.press("one-key speaks");
  expect([p.find("one-key-apply")?.textContent, document.activeElement === p.find("one-key speaks")]).toEqual(["Use Northwind for these 2", true]);
  for (const part of ["thinks", "listens"]) await p.press(`one-key ${part}`);
  expect([p.find("one-key-apply"), p.line(), p.moves()]).toStrictEqual([undefined, "Nothing is switched on, so nothing goes anywhere.", []]);
  expect(p.engine.puts).toEqual([]);
});

test("a service that has no voice lists only what it can do", async () => {
  const p = await openRow();
  p.m.open(TALKING.split(":")[0]!);
  await tick();
  expect([...p.box().querySelectorAll<HTMLElement>("[data-part] .field-label")].map((n) => n.textContent)).toEqual(["Thinks", "Remembers"]);
  expect([p.find("one-key-apply"), p.box().querySelector('[role="switch"]')]).toStrictEqual([undefined, null]);
  expect(p.full("thinks")).toContain("does this already");
});

test("before the press the page names every setting that will change, what is sent and the data terms", async () => {
  const p = await openRow();
  for (const n of p.box().querySelectorAll<HTMLElement>('[role="switch"]')) {
    expect(document.getElementById(n.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(n.closest("[data-part]")?.querySelector(".field-label")?.textContent ?? "-");
    expect(document.getElementById(n.getAttribute("aria-describedby") ?? "")?.textContent).not.toBe("");
  }
  expect(p.find("one-key uk")?.getAttribute("aria-label")).toBe("Speaks Ukrainian: Northwind's voice Ada");
  expect(p.line()).toBe(ON_OFFER);
  const now = "claude-sonnet-4-6";
  expect(p.moves()).toEqual(["Voice setup moves from Easy to Cloud.", `Memory stays with ${now}. Its setting changes from Same as talking to ${now}.`, "North Big joins My models."]);
  expect(p.box().querySelector('[data-note="moves"] .hint')?.textContent).toBe("This turns Easy off");
  expect(p.gets().some((x) => x.startsWith("With your messages go your rules, what Engine remembers about you"))).toBe(true);
  expect(p.gets().at(-1)).toBe("Northwind keeps recordings for 9 days. Northwind data terms");
  expect(p.box().querySelector('[data-note="moves"]')!.compareDocumentPosition(p.find("one-key-apply")!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  await p.press("one-key thinks");
  expect(p.moves()).toEqual(["Voice setup moves from Easy to Cloud."]);
  p.m.card("service").querySelector<HTMLElement>(`[name="sent ${NORTH}"]`)!.click();
  p.m.card("service-data").querySelector<HTMLElement>('[name="terms Northwind"]')!.click();
  await tick();
  expect(p.posts.map((x) => x.body)).toEqual([{ url: "https://north.invalid/data" }]);
});

test("what was named before the press is what the press changes, and nothing else", async () => {
  const p = await openRow();
  const { voice, models, ...rest } = structuredClone(p.engine.get());
  await p.press("one-key-apply");
  const after = p.engine.get();
  expect(after).toMatchObject({ ...rest, myModels: [{ ref: TALKING }, { ref: "north:big" }] });
  expect([voice.mode, after.voice.mode, models.memory, after.models.memory]).toEqual(["easy", "cloud", null, TALKING]);
});

test("one yes is one save; the page then says what the key does and puts it back exactly", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  await p.press("one-key-apply");
  expect(p.engine.puts.map((x) => x.status)).toEqual([200]);
  expect(p.engine.get()).toMatchObject({ models: { brain: "north:big", memory: TALKING }, voice: { mode: "cloud", enabled: true } });
  expect(p.line()).toBe("Thinks, listens and speaks for you.");
  expect(p.find("one-key-apply")).toBeUndefined();
  expect(document.activeElement).toBe(p.find("one-key-back")!);
  await p.press("one-key-back");
  expect(p.engine.get()).toEqual(before);
  expect(p.line()).toBe(ON_OFFER);
});

test("Put back goes away once something it would restore was changed elsewhere", async () => {
  const p = await openRow();
  await p.press("one-key-apply");
  const now = structuredClone(p.engine.get());
  p.engine.set({ ...now, voice: { ...now.voice, mode: "easy" } });
  await p.press("one-key-back");
  expect(p.engine.get().voice.mode).toBe("easy");
  expect(p.box().querySelector('[data-note="one-key-failed"]')?.textContent).toContain("Not saved.");
  expect(p.find("one-key-back")).toBeUndefined();
  expect(p.line()).toBe("Your voice and what Engine says aloud will go to Northwind and are paid with your key.");
});

test("a refused save and settings that changed meanwhile change nothing, and the list says so", async () => {
  const p = await openRow();
  p.answers.put = () => json(400, { issues: ["voice.cloud: refused"] });
  const before = structuredClone(p.engine.get());
  await p.press("one-key-apply");
  expect(p.engine.get()).toEqual(before);
  expect(p.box().querySelector('[data-note="one-key-failed"]')?.textContent).toBe("Not saved. voice.cloud: refused");
  expect(document.activeElement).toBe(p.find("one-key-apply")!);
  delete p.answers.put;
  p.engine.hooks.beforePut = () => {
    delete p.engine.hooks.beforePut;
    p.engine.set({ ...before, voice: { ...before.voice, stt: "parakeet-tdt-0.6b-v3" } });
  };
  await p.press("one-key-apply");
  expect(p.engine.get()).toEqual({ ...before, voice: { ...before.voice, stt: "parakeet-tdt-0.6b-v3" } });
  expect(p.box().querySelector('[data-note="one-key-failed"]')?.textContent).toBe("Not saved. These settings changed meanwhile. Look at the list again.");
});

test("a stand-in picked in the list is saved with the yes and downloaded only after it", async () => {
  const p = await openRow({ services: [EARS_ONLY], states: { "holos-uk": { state: "missing", bytes: 0 }, pokka: { state: "missing", bytes: 0 } } });
  expect([p.short("speaks"), p.full("speaks")]).toEqual(["Can't speak. 497 MB to download", "Northwind can't speak, so this does. 497 MB to download."]);
  await p.press("one-key speaks");
  const zonos = [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes("ZONOS3"))!;
  zonos.click();
  await tick();
  expect(document.activeElement).toBe(p.find("one-key speaks")!);
  expect(p.full("speaks")).toBe("Northwind can't speak, so this does. In Voice, Manual will use it too.");
  await p.press("one-key speaks");
  [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes("Pokka"))!.click();
  await tick();
  expect([p.posts, p.engine.puts]).toEqual([[], []]);
  await p.press("one-key-apply");
  expect(p.posts).toEqual([{ path: "/settings/voice-models/download", body: { model: "pokka" } }]);
  expect(p.box().querySelector("[data-missing]")?.textContent).toContain("Pokka is not on this Mac yet, so the macOS voice speaks.");
  expect(p.box().querySelector("[data-missing] button")?.textContent).toBe("Download");
});

test("the list holds what is on this Mac and the voice of Easy; more models open on their own page and the list waits", async () => {
  const states: Record<string, ModelState> = { "holos-uk": { state: "missing", bytes: 0 }, pokka: { state: "missing", bytes: 0 } };
  const asked: string[] = [];
  const p = await openRow({ states, browse: (kind) => asked.push(kind) });
  const rows = () => [...document.querySelectorAll<HTMLElement>(".dd-panel[data-open] .dd-option")].map((n) => n.textContent);
  await p.press("one-key thinks");
  await p.press("one-key uk");
  expect(rows().slice(0, 2)).toEqual(["Northwind's voice AdaWhat Engine says aloud goes to Northwind.", "PokkaNot downloaded yet"]);
  expect(rows().join()).not.toContain("Holos");
  expect(rows().at(-1)).toBe("Browse more models");
  [...document.querySelectorAll<HTMLElement>(".dd-panel[data-open] .dd-option")].at(-1)!.click();
  await tick();
  expect([asked, p.posts, p.engine.puts]).toEqual([["tts"], [], []]);
  states["holos-uk"] = { state: "installed", bytes: 1 };
  p.oneKey.recheck();
  await tick();
  expect(p.find("one-key-apply")?.textContent).toBe("Use Northwind for these 2");
  await p.press("one-key uk");
  expect(rows().join()).toContain("Holos");
});

test("nothing is asked to download where Engine can't download", async () => {
  const p = await openRow({ canDownload: false, states: { pokka: { state: "missing", bytes: 0 } } });
  await pickPokka(p);
  await p.press("one-key-apply");
  expect(p.box().querySelector("[data-missing]")).not.toBeNull();
  expect(p.posts).toEqual([]);
});

test("a change on this Mac waits while a dropdown is open, and shows once it closes", async () => {
  const states: Record<string, ModelState> = {};
  const p = await openRow({ states });
  await pickPokka(p);
  await p.press("one-key uk");
  const picker = p.find("one-key uk")!;
  states["pokka"] = { state: "missing", bytes: 0 };
  p.oneKey.recheck();
  await tick();
  expect(picker.isConnected).toBe(true);
  expect(document.querySelector(".dd-panel[data-open]")).not.toBeNull();
  expect(p.part("uk")?.textContent).not.toContain("to download");
  picker.click();
  await tick();
  expect(p.part("uk")?.textContent).toContain("497 MB to download");
});

test("the line about what goes out stays the same node while the parts change, so a screen reader hears it", async () => {
  const p = await openRow();
  const said = p.box().querySelector('[role="status"][data-note="sent"]')!;
  const removed: Node[] = [];
  const watch = new window.MutationObserver((all) => { for (const m of all) removed.push(...m.removedNodes); });
  watch.observe(p.box(), { childList: true });
  closers.push(() => { watch.disconnect(); });
  await p.press("one-key thinks");
  expect(said.textContent).toStartWith("Your voice and what Engine says aloud will go to Northwind");
  expect(said.isConnected).toBe(true);
  expect(removed.length).toBeGreaterThan(0);
  expect(removed.includes(said)).toBe(false);
});

test("Put back stays, under the field for a new key, after the key is gone", async () => {
  const view = viewWith();
  const p = await openRow({ view });
  const before = structuredClone(p.engine.get());
  await p.press("one-key-apply");
  view.status.keys = view.status.keys.map((k) => (k.provider === NORTH ? { ...k, state: "missing" } : k));
  await p.c.load();
  await tick();
  expect(p.box().hidden).toBe(false);
  expect(p.text()).toBe("Put back what I had");
  await p.press("one-key-back");
  expect(p.engine.get()).toEqual(before);
  expect(p.box().hidden).toBe(true);
});

test("a save whose answer was lost counts as saved and can be put back; so does the way back", async () => {
  const p = await openRow();
  const before = structuredClone(p.engine.get());
  const saveAndLose = (body: unknown): Promise<Response> => {
    p.engine.set(turned(body) as SettingsView["settings"]);
    return Promise.reject(new TypeError("connection reset"));
  };
  p.answers.put = saveAndLose;
  await p.press("one-key-apply");
  expect(p.box().querySelector('[data-note="one-key-failed"]')?.textContent).toBeUndefined();
  expect(p.line()).toBe("Thinks, listens and speaks for you.");
  await p.press("one-key-back");
  expect(p.box().querySelector('[data-note="one-key-failed"]')?.textContent).toBeUndefined();
  expect(p.engine.get()).toEqual(before);
  expect(p.line()).toBe(ON_OFFER);
});

test("after a lost answer, Put back leaves alone what somebody else changed meanwhile", async () => {
  const p = await openRow();
  p.answers.put = (body) => {
    const next = turned(body) as SettingsView["settings"];
    next.voice.stt = "changed-elsewhere";
    p.engine.set(next);
    return Promise.reject(new TypeError("connection reset"));
  };
  await p.press("one-key-apply");
  p.answers.put = undefined;
  await p.press("one-key-back");
  expect(p.engine.get().voice.mode).toBe("easy");
  expect(p.engine.get().voice.stt).toBe("changed-elsewhere");
});

test("a save that never arrived is still called not saved", async () => {
  const p = await openRow();
  p.answers.put = () => Promise.reject(new TypeError("connection reset"));
  await p.press("one-key-apply");
  expect(p.box().querySelector('[data-note="one-key-failed"]')?.textContent).toStartWith("Not saved.");
  expect(p.find("one-key-back")).toBeUndefined();
  expect(p.engine.get().voice.mode).toBe("easy");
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
  expect([p.part("thinks") === row, (p.find("one-key thinks") as HTMLInputElement).checked]).toEqual([false, false]);
});
