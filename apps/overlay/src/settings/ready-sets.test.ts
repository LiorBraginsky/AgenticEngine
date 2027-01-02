import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { EARS_ONLY, modelsView, NORTH, service, TALKING, viewWith } from "./one-key.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { ModelState, SettingsView } from "./types.js";

const TYPED = ["typed", "in", "a", "test"].join("-");
const WORKS = { reachable: true, models: [{ id: "big", name: "North Big", free: false }] };
const json = (body: unknown, status = 200): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

let m: ModelsHarness;
afterEach(() => m.close());

interface Options {
  view?: SettingsView;
  services?: VoiceServiceView[];
  list?: unknown;
  isFirst?: boolean;
  states?: Record<string, ModelState>;
}

function noKeyYet(view: SettingsView, isFirst: boolean): SettingsView {
  view.keyEntry = true;
  view.catalog.providers.find((p) => p.keyProvider === NORTH)!.account = { company: "Northwind", place: "its console", keysAt: "https://north.invalid/keys" };
  view.status.keys.find((k) => k.provider === NORTH)!.state = "missing";
  if (isFirst) {
    view.status.keys[0]!.state = "missing";
    view.status.running.brain = { ref: null, error: "no key" };
  }
  return view;
}

async function afterKey({ view = viewWith(), services = [service({ key: "missing" })], list = WORKS, isFirst = false, states = {} }: Options = {}) {
  const engine = revisioned(noKeyYet(view, isFirst));
  const posts: { path: string; body: unknown }[] = [];
  const answers: { list: unknown; put?: () => Promise<Response>; wait?: Promise<void> } = { list };
  const api = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: async (url: string, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(url);
      if (init?.method === "POST") posts.push({ path: pathname, body: JSON.parse(String(init.body)) as unknown });
      if (pathname === "/settings/voice-services") return json({ services });
      if (pathname.startsWith("/settings/voice-models")) return json(modelsView(states));
      if (pathname === "/settings/remote-models") return json(answers.list);
      if (pathname === "/settings/key") view.status.keys = view.status.keys.map((k) => (k.provider === NORTH ? { ...k, state: "present" as const } : k));
      if (init?.method === "PUT") {
        await answers.wait;
        if (answers.put !== undefined) return answers.put();
      }
      return engine.fetchFn(url, init);
    },
  };
  m = await openModels(api);
  m.open(NORTH);
  await tick();
  const before = structuredClone(engine.get());
  await saveKey();
  return { engine, posts, answers, before };
}

const find = <T extends HTMLElement = HTMLElement>(selector: string): T | null => m.card().querySelector<T>(selector);
const press = async (name: string): Promise<void> => {
  const el = (name === "toast-undo" ? m.root : m.card()).querySelector<HTMLElement>(`[name="${name}"]`)!;
  el.focus();
  el.click();
  await tick();
};
async function saveKey(): Promise<void> {
  find<HTMLInputElement>('[name="setup-key"]')!.value = TYPED;
  find('[data-action="save-key"]')!.click();
  await tick();
}
const sets = (): (string | null)[][] => [...m.card().querySelectorAll("[data-set]")].map((n) => [n.querySelector(".ds-press-title")!.textContent, n.querySelector(".sp-set-lines > :first-child")!.textContent]);
const first = (id: string): string | null | undefined => find(`[data-set="${id}"] .sp-set-lines > :nth-child(2)`)?.textContent;
const switches = (): Record<string, boolean> => Object.fromEntries([...m.card().querySelectorAll<HTMLInputElement>('[data-one-key] [role="switch"]')].map((n) => [n.name.replace("one-key ", ""), n.checked]));
const inSight = (): (string | null)[] => [...m.card().querySelectorAll(".sp-before")].map((n) => n.textContent);
const said = (): string | null | undefined => m.root.querySelector('[data-toast] .st-toast-text')?.textContent ?? "";
const points = (id: string): string[] => pointsIn(find(`[data-set="${id}"]`)).map((x) => `${x.title}: ${x.text}`);

test("right after a key the page asks once what the service should do, each choice with what it changes, and nothing is chosen", async () => {
  const { engine } = await afterKey();
  expect(find("[data-one-key] h2")?.textContent).toBe("What should Northwind do?");
  expect(sets()).toEqual([
    ["Hear and speak", "Sends voice and answers"],
    ["Everything", "Sends your talks, voice and memory"],
    ["Only think", "Sends messages, rules and memory"],
    ["Nothing for now", "The key stays in your Keychain"],
  ]);
  for (const [, line] of sets()) expect(line!.split(" ").length).toBeLessThanOrEqual(6);
  expect([switches(), engine.puts]).toEqual([{}, []]);
  expect(inSight()).toEqual(["Any cost goes to your key", "Listening or speaking turns Easy off", "Northwind doesn't list Ukrainian for speaking.", "Thinks turns Remembers on too, so talks and facts go to Northwind."]);
  expect(find("[data-terms]") === null).toBe(false);
  expect(points("voice")).toEqual(expect.arrayContaining(["Listens: Northwind instead of Whisper large-v3-turbo on this Mac.", "What stays: Thinks: claude-sonnet-4-6.", "Voice setup: Voice setup moves from Easy to Cloud."]));
  expect(m.card().querySelectorAll(".ds-btn-primary")).toHaveLength(0);
});

test.each([
  ["voice", { thinks: false, listens: true, speaks: true, remembers: false }, "Northwind listens and speaks now."],
  ["all", { thinks: true, listens: true, speaks: true, remembers: true }, "Northwind thinks, listens, speaks and remembers now."],
  ["think", { thinks: true, listens: false, speaks: false, remembers: true }, "Northwind thinks and remembers now."],
] as const)("%s: one press is one save, the switches then show it, and one Undo takes all of it back", async (id, on, words) => {
  const { engine, before } = await afterKey();
  await press(`set ${id}`);
  expect([engine.puts.map((x) => x.status), sets(), switches(), said()]).toEqual([[200], [], on, words]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("What Northwind does for you");
  await press("toast-undo");
  expect([engine.get(), engine.puts.length, said(), sets()]).toEqual([before, 2, "Undone", []]);
});

test("a set gives the same settings as its switches pressed one by one", async () => {
  const one = await afterKey();
  await press("set all");
  const bySet = one.engine.get();
  m.close();
  const other = await afterKey();
  await press("set none");
  for (const part of ["thinks", "listens", "speaks"]) await press(`one-key ${part}`);
  expect(bySet).toEqual(other.engine.get());
});

test("Nothing for now saves nothing, shows the switches, and the question does not come back", async () => {
  const { engine, before } = await afterKey();
  await press("set none");
  expect([engine.get(), engine.puts, sets(), switches()]).toEqual([before, [], [], { thinks: false, listens: false, speaks: false, remembers: false }]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("What Northwind does for you");
  m.open(TALKING.split(":")[0]!);
  m.open(NORTH);
  await tick();
  expect(sets()).toEqual([]);
});

test("leaving the page changes nothing, and the question does not come back for that key", async () => {
  const { engine } = await afterKey();
  m.open(TALKING.split(":")[0]!);
  await tick();
  expect(sets()).toEqual([]);
  m.open(NORTH);
  await tick();
  expect([sets(), Object.values(switches()), engine.puts]).toEqual([[], [false, false, false, false], []]);
  await press("change-key");
  await saveKey();
  expect([m.at(), sets()]).toEqual(["service", []]);
});

test("a service that already had its key never asks", async () => {
  await afterKey();
  m.close();
  const engine = revisioned(viewWith());
  m = await openModels({ baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000, fetchFn: (url, init) => (new URL(url).pathname === "/settings/voice-services" ? json({ services: [service()] }) : engine.fetchFn(url, init)) });
  m.open(NORTH);
  await tick();
  expect([sets(), Object.keys(switches()).length]).toEqual([[], 4]);
});

test("the first key already chose a model: the page says what is on, offers only the rest, and Nothing for now leaves it", async () => {
  const { engine } = await afterKey({ isFirst: true });
  expect(engine.get().models.brain).toBe("north:big");
  expect(find('[data-note="connected"]')?.textContent).toBe("✓ Connected. North Big answers you now.");
  expect(sets()).toEqual([["Everything", "Sends voice and answers too"], ["Nothing for now", "Thinks and remembers, as now"]]);
  const { models } = engine.get();
  await press("set all");
  expect([engine.get().models, engine.get().voice.cloud, said()]).toMatchObject([models, { hear: { service: "north" }, speak: { service: "north" } }, "Northwind listens and speaks now."]);
  await press("toast-undo");
  expect([engine.get().models, engine.get().voice.mode]).toEqual([models, "easy"]);
});

test("a key that leaves nothing to choose brings no question, not even after a job is switched off", async () => {
  const mine = [{ ref: "north:big", name: "North Big" }, { ref: TALKING, name: "Claude" }];
  await afterKey({ services: [], view: viewWith({}, { models: { brain: "north:big", fast: "north:big", memory: null }, myModels: mine }) });
  expect([sets(), switches()]).toEqual([[], { thinks: true, remembers: true }]);
  await press("one-key thinks");
  expect([sets(), switches()]).toEqual([[], { thinks: false, remembers: false }]);
});

test("only what the service can really do is offered", async () => {
  await afterKey({ services: [EARS_ONLY] });
  expect(sets().map(([title]) => title)).toEqual(["Everything", "Only think", "Nothing for now"]);
  expect(sets()[0]?.[1]).toBe("Sends messages, voice and memory");
  m.close();
  await afterKey({ services: [] });
  expect(sets()).toEqual([["Everything", "Sends messages, rules, talks and facts"], ["Nothing for now", "The key stays in your Keychain"]]);
  m.close();
  const forced = viewWith();
  forced.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  await afterKey({ view: forced });
  expect(sets().map(([title]) => title)).toEqual(["Hear and speak", "Nothing for now"]);
});

test("Voice stays off: the page says so before the press and after it", async () => {
  const { engine } = await afterKey({ view: viewWith({ enabled: false }) });
  expect(inSight()[1]).toBe("Voice is off now. Listening and speaking start when Voice is on.");
  expect(["voice", "all", "think", "none"].map(first)).toStrictEqual(["Voice is off", "Voice is off", undefined, undefined]);
  await press("set all");
  expect([engine.get().voice.enabled, said()]).toEqual([false, "Northwind thinks and remembers now. It listens and speaks when Voice is on."]);
});

test("a download that a set brings is in sight before the press, and starts only with it", async () => {
  const { posts } = await afterKey({ states: { "ear-helper": { state: "missing", bytes: 0 } } });
  const downloads = (): unknown[] => posts.filter((x) => x.path.endsWith("/download")).map((x) => x.body);
  expect([inSight().some((t) => t?.includes("Engine will download 10 MB")), downloads()]).toEqual([true, []]);
  await press("set voice");
  expect(downloads()).toEqual([{ model: "ear-helper" }]);
});

test("each set says itself, in at most 6 words, what it downloads and that Voice is off", async () => {
  await afterKey({ view: viewWith({ enabled: false }), states: { "ear-helper": { state: "missing", bytes: 0 } } });
  expect(["voice", "all", "think", "none"].map(first)).toStrictEqual(["10 MB to download. Voice off", "10 MB to download. Voice off", undefined, undefined]);
  m.close();
  await afterKey({ states: { "ear-helper": { state: "missing", bytes: 0 } } });
  expect(first("voice")).toBe("10 MB to download");
});

test("who pays stands over the sets, before the first press", async () => {
  await afterKey();
  const payer = [...m.card().querySelectorAll(".sp-before")].find((n) => n.textContent === "Any cost goes to your key")!;
  expect(payer.compareDocumentPosition(find("[data-set]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("Undo of a set is gone once one of its jobs was given to something else, and a job given since stays", async () => {
  const { engine } = await afterKey();
  await press("set voice");
  await press("one-key remembers");
  const memory = engine.get().models.memory;
  await press("toast-undo");
  expect([memory, engine.get().models.memory, engine.get().voice.cloud?.hear?.service]).toEqual(["north:big", null, "north"]);
  m.close();
  const other = await afterKey();
  await press("set voice");
  const now = structuredClone(other.engine.get());
  other.engine.set({ ...now, voice: { ...now.voice, cloud: { ...now.voice.cloud!, hear: { service: "lark" } } } });
  await m.controller.load();
  await tick();
  expect([m.root.querySelector('[name="toast-undo"]') === null, other.engine.get().voice.cloud?.hear?.service]).toEqual([true, "lark"]);
});

test("a refused save says so, changes nothing and leaves the question to try again", async () => {
  const { engine, answers, before } = await afterKey();
  answers.put = () => json({ issues: ["voice.cloud: refused"] }, 400);
  await press("set voice");
  expect([engine.get(), find('[data-note="one-key-failed"]')?.textContent, sets().length]).toEqual([before, "Not saved. voice.cloud: refused", 4]);
  expect(sets().map(([, line]) => line === "Not saved")).toEqual([true, false, false, false]);
  expect(document.activeElement === find('[name="set voice"]')).toBe(true);
  delete answers.put;
  await press("set voice");
  expect([find('[data-note="one-key-failed"]')?.textContent, said()]).toStrictEqual([undefined, "Northwind listens and speaks now."]);
});

test("while a set is being saved another press does nothing", async () => {
  const p = await afterKey();
  let go = (): void => undefined;
  p.answers.wait = new Promise((resolve) => { go = resolve; });
  await press("set voice");
  await press("set all");
  await press("set none");
  expect([sets().length, find('[name="set all"]')?.getAttribute("aria-disabled")]).toEqual([4, "true"]);
  go();
  await tick();
  expect([p.engine.puts.length, switches()]).toEqual([1, { thinks: false, listens: true, speaks: true, remembers: false }]);
});

const clickAt = (el: HTMLElement, x: number, after = 0): void => {
  const e = new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 40 });
  if (after > 0) Object.defineProperty(e, "timeStamp", { value: performance.now() + after });
  el.dispatchEvent(e);
};

test("the second press of a double click flips no switch that came under the pointer; a press elsewhere or later works", async () => {
  const { engine } = await afterKey();
  clickAt(find('[name="set voice"]')!, 300);
  await tick();
  clickAt(find('[name="one-key listens"]')!, 302);
  await tick();
  expect([engine.puts.length, switches()["listens"]]).toEqual([1, true]);
  clickAt(find('[name="one-key listens"]')!, 302, 5000);
  await tick();
  expect([engine.puts.length, switches()["listens"]]).toEqual([2, false]);
  clickAt(find('[name="one-key speaks"]')!, 500);
  await tick();
  expect(engine.puts.length).toBe(3);
});

test.each([
  ["could not be checked", { reachable: false, reason: "unreachable" }],
  ["has no credit", { reachable: false, reason: "no_credit" }],
])("a key that %s brings no question, only the switches", async (_name, list) => {
  await afterKey({ list });
  expect([sets(), Object.keys(switches()).length]).toEqual([[], 4]);
});
