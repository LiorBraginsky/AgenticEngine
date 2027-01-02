import { afterEach, expect, test } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { filterModels, modelFacts, modelList, modelPrice, NO_FILTER, type ListModel } from "./model-list.js";

const MODELS: ListModel[] = [
  { id: "a/old-free", name: "Old Free", maker: "Alpha", free: true, inPrice: 0, outPrice: 0, created: 1 },
  { id: "b/new-dear", name: "New Dear", maker: "Beta", inPrice: 5, outPrice: 25, images: true, contextTokens: 1_000_000, created: 3 },
  { id: "b/mid", name: "Mid", maker: "Beta", inPrice: 0.075, outPrice: 0.3, contextTokens: 131_072, created: 2 },
  { id: "c/varies", name: "Auto", maker: "Gamma", created: 0 },
];
const ids = (list: readonly ListModel[]): string[] => list.map((m) => m.id);
const by = (change: Partial<typeof NO_FILTER>): string[] => ids(filterModels(MODELS, { ...NO_FILTER, ...change }));

let host: HTMLElement | undefined;
afterEach(() => { host?.remove(); });
function show(o: Parameters<typeof modelList>[0]) {
  const list = modelList(o);
  host = document.createElement("div");
  host.append(...list.nodes);
  document.body.appendChild(host);
  const at = (sel: string): HTMLElement => host!.querySelector<HTMLElement>(sel)!;
  return { list, at, rows: () => [...host!.querySelectorAll<HTMLElement>(".ml-row")].map((r) => r.dataset["model"]), groups: () => [...host!.querySelectorAll(".ml-group")].map((g) => g.textContent) };
}
const long = Array.from({ length: 12 }, (_, i): ListModel => ({ id: `m/${i}`, name: `Model ${i}`, maker: i < 3 ? "Few" : "Many", created: i }));

test("every word must match the name, maker or id; filters add up", () => {
  expect(by({ text: "beta DEAR" })).toEqual(["b/new-dear"]);
  expect(by({ free: true })).toEqual(["a/old-free"]);
  expect(by({ cheap: true })).toEqual(["b/mid", "a/old-free"]);
  expect(by({ cheap: true, maker: "Beta" })).toEqual(["b/mid"]);
  expect(by({ images: true, free: true })).toEqual([]);
});

test("newest first, or cheapest with unknown prices last, or by name", () => {
  expect(by({})).toEqual(["b/new-dear", "b/mid", "a/old-free", "c/varies"]);
  expect(by({ sort: "price" })).toEqual(["a/old-free", "b/mid", "b/new-dear", "c/varies"]);
  expect(by({ sort: "name" })).toEqual(["c/varies", "b/mid", "b/new-dear", "a/old-free"]);
});

test("a row says who made the model, how much it reads, whether it sees images, and its price", () => {
  expect(MODELS.map(modelFacts)).toEqual(["Alpha", "Beta · 1M context · sees images", "Beta · 131K context", "Gamma"]);
  expect(MODELS.map(modelPrice)).toEqual(["Free", "$5 in · $25 out", "$0.075 in · $0.3 out", ""]);
});

test("a long list has search and filters, suggested first; a pick hidden by a filter is kept and named", () => {
  const { list, at, rows, groups } = show({ models: long, suggested: ["m/2", "m/gone"] });
  expect(list.value()).toBe("m/2");
  expect(groups()).toEqual([]);
  expect(rows()[0]).toBe("m/2");
  expect([...host!.querySelectorAll<HTMLElement>(".ml-row")].filter((r) => r.textContent?.includes("Good first choice")).map((r) => r.dataset["model"])).toEqual(["m/2"]);
  at('.ml-row[data-model="m/7"]').click();
  const maker = listOn(host!, "model-maker");
  expect(maker.labels()).toEqual(["All makers", "Many (9)", "Few (3)"]);
  maker.pick("Few (3)");
  expect(rows()).toEqual(["m/2", "m/1", "m/0"]);
  expect(list.value()).toBe("m/7");
  expect(at('[data-note="hidden-pick"]').hidden).toBe(false);
  expect(at('[data-note="hidden-pick"]').textContent).toBe("Still picked: Model 7");
});

test("nothing fits: the list says how to get out of it", () => {
  const { at, rows } = show({ models: long });
  at('[data-filter="free"]').click();
  expect(at('[data-filter="free"]').getAttribute("aria-pressed")).toBe("true");
  expect(rows()).toEqual([]);
  expect(at(".ml-none").textContent).toBe("No model fits. Clear a filter or try another word.");
});

test("the model in use comes first when it is none of the suggested ones", () => {
  const { groups, rows } = show({ models: long, suggested: ["m/2"], selected: "m/5", inUse: "m/0" });
  expect(groups()).toEqual(["In use now", "Other models"]);
  expect(rows().slice(0, 2)).toEqual(["m/0", "m/2"]);
  expect(host!.querySelector<HTMLElement>('.ml-row[aria-checked="true"]')!.dataset["model"]).toBe("m/5");
});

test("the good first choice is the same model when it is the one in use", () => {
  show({ models: long, suggested: ["m/2", "m/3"], selected: "m/2", inUse: "m/2" });
  expect([...host!.querySelectorAll<HTMLElement>(".ml-row")].filter((r) => r.textContent?.includes("Good first choice")).map((r) => r.dataset["model"])).toEqual(["m/2"]);
});

test("a short list is only its rows; arrows move the pick, with one tab stop", () => {
  const picks: string[] = [];
  const { at, groups } = show({ models: long.slice(0, 3), suggested: ["m/0", "m/1", "m/2"], onChange: (id) => picks.push(id) });
  expect(host!.querySelector('input[type="search"]')).toBeNull();
  expect(groups()).toEqual([]);
  at('.ml-row[data-model="m/0"]').focus();
  at('.ml-row[data-model="m/0"]').dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  expect(picks).toEqual(["m/1"]);
  expect((document.activeElement as HTMLElement).dataset["model"]).toBe("m/1");
  expect([...host!.querySelectorAll<HTMLElement>(".ml-row")].map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
});
