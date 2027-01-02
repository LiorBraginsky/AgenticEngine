import { afterEach, expect, test } from "bun:test";
import { ENGINE_LOCAL_SERVER } from "./local-servers.js";
import type { AnswersNow } from "./answers-now.js";
import type { OfferPlace } from "./get-models.js";
import { mountMyModels, type MyModelsPanel } from "./my-models-panel.js";
import { A, B, DEFAULT, OURS, fakeEngine, flush, noticeIn, routerView, type FakeEngine } from "./my-models.test-util.js";

let host: HTMLElement;
let now: AnswersNow | undefined;
let panel: MyModelsPanel;
let calls: string[];
let notice: ReturnType<typeof noticeIn>;
afterEach(() => host.remove());

async function mount(e: FakeEngine): Promise<void> {
  host = document.createElement("section");
  document.body.appendChild(host);
  calls = [];
  now = undefined;
  const mine = document.createElement("div");
  host.append(mine);
  notice = noticeIn(host);
  panel = mountMyModels(mine, { api: e.api, tell: notice.tell, onSaved: () => calls.push("saved"), onAnswer: (a) => { now = a; }, onMore: () => calls.push("more"), schedule: () => () => undefined });
  await panel.refresh();
  await flush();
}

const q = <T extends HTMLElement>(sel: string): T => {
  const n = host.querySelector<T>(sel);
  if (n === null) throw new Error(`no ${sel}`);
  return n;
};
const click = async (sel: string): Promise<void> => {
  q(sel).click();
  await flush();
};
const openMore = async (place?: OfferPlace): Promise<void> => {
  host.append(panel.offers.el);
  panel.more(place);
  await flush();
};
const leaveMore = async (): Promise<void> => {
  panel.leaveMore();
  panel.offers.el.remove();
  await flush();
};
const offered = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>('[role="checkbox"]')].map((r) => r.dataset["model"]);
const offer = (ref: string): string => `[role="checkbox"][data-model="${ref}"]`;
const type = (text: string): void => {
  const box = q<HTMLInputElement>('[name="model-search"]');
  box.value = text;
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
};
const row = (ref: string): string => `.ml-row[data-model="${ref}"]`;
const inUse = (): (string | undefined)[] => [...host.querySelectorAll<HTMLElement>('[role="radio"][aria-checked="true"]')].map((r) => r.dataset["model"]);
const two = () => routerView({ models: { brain: A, fast: A, memory: null }, myModels: [{ ref: A, name: "Model A" }, { ref: OURS, name: "Ours" }] });

test("Get more models leaves the list where it is and opens another page", async () => {
  await mount(fakeEngine(two()));
  await click('[name="get-models"]');
  expect(calls).toEqual(["more"]);
  expect([inUse(), offered()]).toEqual([[A], []]);
});

test("Get more models: the words and the two places narrow the offer, and a search that fits nothing says so", async () => {
  await mount(fakeEngine(two()));
  await openMore("services");
  const chip = (place: OfferPlace) => q(`[data-place="${place}"]`);
  expect([chip("services").getAttribute("aria-pressed"), offered()]).toEqual(["true", [DEFAULT, OURS, A, B]]);
  type("model b");
  expect([offered(), q('[data-note="none"]').hidden]).toEqual([[B], true]);
  type("nothing has this name");
  expect([offered(), q('[data-note="none"]').hidden]).toEqual([[], false]);
  type("");
  chip("mac").click();
  expect(offered()).toEqual(["openai-compat:qwen3:8b@ollama"]);
  chip("mac").click();
  expect(offered()).toHaveLength(5);
});

test("Get more models: coming back starts with no words left from last time", async () => {
  await mount(fakeEngine(two()));
  await openMore();
  type("model b");
  await leaveMore();
  await openMore();
  expect([q<HTMLInputElement>('[name="model-search"]').value, offered().length]).toEqual(["", 5]);
});

test("one click talks with another model; the one in use has no Remove", async () => {
  const e = fakeEngine(two());
  await mount(e);
  expect(inUse()).toEqual([A]);
  expect(host.querySelectorAll('[data-action="remove"]')).toHaveLength(1);
  q(row(OURS)).focus();
  await click(row(OURS));
  expect(inUse()).toEqual([OURS]);
  expect(e.view.settings.models.brain).toBe(OURS);
  expect((document.activeElement as HTMLElement).dataset["model"]).toBe(OURS);
  expect(calls).toEqual(["saved"]);
});

test("an answer that changes nothing leaves the list as it is; one that changes a row leaves Get more models focused", async () => {
  const e = fakeEngine(two());
  await mount(e);
  const [add, ours] = [q('[name="get-models"]'), q(row(OURS))];
  add.focus();
  panel.redraw();
  await panel.refresh();
  await flush();
  expect(q(row(OURS)) === ours).toBe(true);
  expect(document.activeElement === add).toBe(true);
  e.view.settings.myModels![1]!.name = "Renamed";
  await panel.refresh();
  expect(q(row(OURS)).textContent).toContain("Renamed");
  expect(document.activeElement === add).toBe(true);
});

test("a switch that was not saved says so and stays on the old model", async () => {
  const e = fakeEngine(two());
  await mount(e);
  e.down = true;
  await click(row(OURS));
  expect(q('[data-note="failed"]').textContent).toContain("unreachable");
  expect(inUse()).toEqual([A]);
  e.down = false;
  await click(row(OURS));
  expect(inUse()).toEqual([OURS]);
  expect(host.querySelector('[data-note="failed"]')).toBeNull();
});

test("tools are offered for a model of ours not suggested, with the warning, and stay with that model", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await click('[name="my-model-tools"]');
  expect(e.view.settings.endpoints["router"]?.tools).toBe(true);
  expect(e.view.settings.myModels?.find((m) => m.ref === A)?.tools).toBe(true);
  expect(host.querySelector('[data-note="tools-warning"]')).not.toBeNull();
  await click(row(OURS));
  expect(e.view.settings.endpoints["router"]?.tools).toBe(false);
  expect(host.querySelector('[name="my-model-tools"]')).toBeNull();
});

test("Get more models: ticks from every connected service, saved at once, the model in use stays ticked", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await openMore();
  const listed = [...host.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  expect(listed.map((r) => [r.dataset["model"], r.getAttribute("aria-checked")])).toEqual([
    ["openai-compat:qwen3:8b@ollama", "false"], [DEFAULT, "false"], [OURS, "true"], [A, "true"], [B, "false"],
  ]);
  await click(offer(B));
  await click(offer(OURS));
  await click(offer(A));
  expect(e.view.settings.myModels?.map((m) => m.ref)).toEqual([A, B]);
  expect(e.view.settings.models.brain).toBe(A);
  await leaveMore();
  expect([...host.querySelectorAll('[role="radio"] .ml-name')].map((n) => n.textContent)).toEqual(["Model A", "Model B"]);
});

test("Get more models: a tick that was not saved goes back and says why", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await openMore();
  e.down = true;
  await click(offer(B));
  expect(q(offer(B)).getAttribute("aria-checked")).toBe("false");
  expect(q('[data-note="failed"]').hidden).toBe(false);
});

test("Get more models: when a full list does not load, the suggested ones are offered and the screen says so", async () => {
  const e = fakeEngine(two());
  e.remote = { reachable: false, reason: "unreachable" };
  await mount(e);
  await openMore();
  expect(host.querySelector(offer(OURS))).not.toBeNull();
  expect(host.textContent).toContain("The full list from Router didn't load");
});

test("the band names the model picked last and its service, and only that row says Answers you", async () => {
  await mount(fakeEngine(two()));
  expect(now).toMatchObject({ ok: true, title: "Model A", service: { name: "Router" } });
  expect(now?.problem).toBeUndefined();
  await click(row(OURS));
  expect(now?.title).toBe("Ours");
  expect([...host.querySelectorAll('[role="radio"]')].map((r) => [r.querySelector(".ml-name")?.textContent, r.querySelector(".mm-now")?.textContent ?? ""])).toEqual([["Model A", ""], ["Ours", "Answers you"]]);
});

const onThisMac = (server: string, label: string) => {
  const v = routerView({ models: { brain: `openai-compat:small@${server}`, fast: null, memory: null }, myModels: [{ ref: `openai-compat:small@${server}`, name: "Small" }] });
  v.catalog.localServers = [{ name: server, label, baseUrl: "http://127.0.0.1:1/v1", profile: "generic" }];
  return v;
};

test("a model of an app that is not running can't answer: the band says so, and Check again finds it once the app runs", async () => {
  const e = fakeEngine(onThisMac("shelf", "Shelf"));
  let local: unknown = { reachable: false, reason: "unreachable" };
  const real = e.api.fetchFn;
  e.api.fetchFn = (u, i) => (new URL(u).pathname === "/settings/local-models" ? Promise.resolve(new Response(JSON.stringify(local))) : real(u, i));
  await mount(e);
  expect(now).toMatchObject({ ok: false, title: "Small", problem: "Shelf is not running. Open it, then check again", fix: "check" });
  expect(q(".mm-problem").textContent).toBe("Can't answer now");
  const again = async (reply: unknown): Promise<void> => {
    local = reply;
    await panel.refresh();
    await flush();
  };
  await again({ reachable: true, models: ["other"] });
  expect(now).toMatchObject({ ok: false, problem: "Shelf no longer has this model", fix: "mac-models" });
  await again({ reachable: true, models: ["small:latest"] });
  expect(now).toMatchObject({ ok: true, service: { name: "Shelf", local: true } });
  expect(q(".mm-now").textContent).toBe("Answers you");
});

test("Engine's own model server that is still starting is not called an app to open", async () => {
  const e = fakeEngine(onThisMac(ENGINE_LOCAL_SERVER, "Engine"));
  await mount(e);
  expect(now).toMatchObject({ ok: false, problem: "Engine's own models are not running yet. Wait a moment, then check again", fix: "check" });
});

test("nothing connected: no list, one way forward", async () => {
  const v = routerView({ models: { brain: null, fast: null, memory: null } }, "missing");
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await mount(fakeEngine(v));
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
  expect(now).toMatchObject({ ok: false, title: "No model yet", problem: "Engine needs a model to answer you", fix: "connect" });
});

test("leaving Get more models before the saves finish: the list still shows them, and a save that failed is said", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await openMore();
  q(offer(B)).click();
  await leaveMore();
  expect(host.querySelector(row(B))).not.toBeNull();
  await openMore();
  e.down = true;
  q(offer(DEFAULT)).click();
  await leaveMore();
  expect(q('[data-note="failed"]').textContent).toContain("unreachable");
});

test("keyboard focus stays on the tools switch, and goes to the model in use after Remove", async () => {
  await mount(fakeEngine(two()));
  q('[name="my-model-tools"]').focus();
  await click('[name="my-model-tools"]');
  expect((document.activeElement as HTMLElement).getAttribute("name")).toBe("my-model-tools");
  q('[data-action="remove"]').focus();
  await click('[data-action="remove"]');
  expect((document.activeElement as HTMLElement).dataset["model"]).toBe(A);
});

test("after the last model is removed the focus goes to Get more models, where no Undo stands", async () => {
  await mount(fakeEngine(routerView({ agent: "mock", models: { brain: null, fast: null, memory: null }, myModels: [{ ref: A, name: "Model A" }] })));
  q('[data-action="remove"]').focus();
  await click('[data-action="remove"]');
  expect(q('[data-note="none"]').textContent).toContain("No model yet");
  expect((document.activeElement as HTMLElement).dataset["action"]).toBe("get-models");
});

test("Get more models: a listed model of a person's own server is there too, with the way to add more", async () => {
  const own = "openai-compat:big@custom";
  const v = two();
  v.settings.endpoints["custom"] = { baseUrl: "https://own.example/v1", profile: "generic" };
  v.settings.myModels?.push({ ref: own, name: "big" });
  await mount(fakeEngine(v));
  await openMore();
  expect(q(offer(own)).getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("To add a model from your own server");
});

test("after leaving Get more models, a later save that worked does not hide the one that failed", async () => {
  const e = fakeEngine(two());
  await mount(e);
  await openMore();
  const real = e.api.fetchFn;
  let puts = 0;
  e.api.fetchFn = (u, i) => (i?.method === "PUT" && ++puts === 1 ? Promise.resolve(new Response("", { status: 500 })) : real(u, i));
  q(offer(B)).click();
  q(offer(OURS)).click();
  await leaveMore();
  expect(puts).toBe(2);
  expect(q('[data-note="failed"]').textContent).toContain("unreachable");
});

test("Get more models: a model the service has and we never heard of is offered, under All models, with its price unknown", async () => {
  const e = fakeEngine(two());
  const [service = "", ours = ""] = DEFAULT.split(/:(.*)/);
  e.vendor = { reachable: true, models: [{ id: "brand-new", name: "Brand New", free: false }, { id: ours, name: "Our pick", free: false, inPrice: 2, outPrice: 10 }] };
  await mount(e);
  await openMore();
  const fresh = q(offer(`${service}:brand-new`));
  expect(fresh.textContent).toContain("Brand New");
  expect(fresh.textContent).toContain("Price unknown");
  expect(q(offer(DEFAULT)).textContent).toContain("$2 in · $10 out");
  const order = [...host.querySelectorAll(".ml-group, .ml-row")].map((n) => (n instanceof HTMLElement ? n.dataset["model"] ?? n.textContent : ""));
  const at = (what: string): number => order.findIndex((o) => o?.startsWith(what));
  expect(at("Suggested")).toBeLessThan(at(DEFAULT));
  expect(at("All models")).toBeGreaterThan(at(DEFAULT));
  expect(at(`${service}:brand-new`)).toBeGreaterThan(at("All models"));
});

test("Pause on Thinks rests a model: its row says so and can't be picked, until Undo or Resume", async () => {
  const e = fakeEngine(two());
  await mount(e);
  expect([...host.querySelectorAll<HTMLElement>('[data-action="pause"]')].map((b) => b.getAttribute("aria-label"))).toEqual(["Pause Ours"]);
  q('[data-action="pause"]').focus();
  await click('[data-action="pause"]');
  expect(e.view.settings.myModels?.[1]).toEqual({ ref: OURS, name: "Ours", paused: true });
  expect([q(`${row(OURS)} .mm-now`).textContent, q(row(OURS)).getAttribute("aria-disabled"), (document.activeElement as HTMLElement).dataset["action"]]).toEqual(["Paused", "true", "resume"]);
  await click(row(OURS));
  expect(inUse()).toEqual([A]);
  await click('[name="toast-undo"]');
  expect([e.view.settings.myModels?.[1], notice.said()]).toEqual([{ ref: OURS, name: "Ours" }, "Undone"]);
  await click('[data-action="pause"]');
  await click('[data-action="resume"]');
  expect(e.view.settings.myModels?.[1]).toEqual({ ref: OURS, name: "Ours" });
  await click(row(OURS));
  expect(inUse()).toEqual([OURS]);
});

test("a model that remembers says so and has no Pause", async () => {
  const v = two();
  v.settings.models.memory = OURS;
  await mount(fakeEngine(v));
  expect([q(`${row(OURS)} .mm-now`).textContent, host.querySelector('[data-action="pause"]')]).toEqual(["Remembers", null]);
});

test("Undo of Resume is gone once the model answers, so nothing tries to pause it", async () => {
  const v = two();
  v.settings.myModels![1]!.paused = true;
  const e = fakeEngine(v);
  await mount(e);
  await click('[data-action="resume"]');
  expect(q('[name="toast-undo"]').textContent).toBe("Undo");
  await click(row(OURS));
  expect([inUse(), host.querySelector('[name="toast-undo"]') === null, notice.said()]).toEqual([[OURS], true, ""]);
});

test("quick presses on two rows of Thinks both count, and after Undo the keyboard is on the row pressed last", async () => {
  const v = two();
  v.settings.myModels!.push({ ref: B, name: "Model B" });
  const e = fakeEngine(v);
  await mount(e);
  const pause = (ref: string): string => `[data-focus="pause ${ref}"]`;
  q(pause(OURS)).click();
  q(pause(B)).focus();
  q(pause(B)).click();
  await flush();
  expect(e.view.settings.myModels?.map((m) => m.paused)).toStrictEqual([undefined, true, true]);
  expect((document.activeElement as HTMLElement).dataset["focus"]).toBe(`pause ${B}`);
  q('[name="toast-undo"]').focus();
  await click('[name="toast-undo"]');
  expect(e.view.settings.myModels?.map((m) => m.paused)).toStrictEqual([undefined, true, undefined]);
  expect((document.activeElement as HTMLElement).dataset["focus"]).toBe(`pause ${B}`);
});
