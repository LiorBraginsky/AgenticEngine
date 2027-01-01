import { afterEach, expect, test } from "bun:test";
import { A, OURS, fakeEngine, flush, routerView, type FakeEngine } from "../settings/my-models.test-util.js";
import { mountModelSwitch, type ModelSwitch } from "./model-switch.js";
import { listOn, pressKey, type ListOnPage } from "../ui/dropdown/dropdown.test-util.js";
import { createPalette } from "./palette.js";

let host: HTMLElement;
let sw: ModelSwitch;
let opened: number;
afterEach(() => host.remove());

async function mount(e: FakeEngine): Promise<void> {
  host = document.createElement("div");
  document.body.appendChild(host);
  opened = 0;
  const palette = createPalette(host, { onAsk() {}, onCommand: (id) => { if (id === "model") void sw.open(); }, onCopy() {}, busy: () => false });
  palette.input.addEventListener("keydown", (ev) => { if (palette.handleKey(ev)) ev.preventDefault(); });
  sw = mountModelSwitch({ api: e.api, palette, write: (task) => task(), openSettings: () => { opened++; } });
  await flush();
}

const list = (): ListOnPage => listOn(host, "model");
const chip = (): HTMLButtonElement => list().trigger;
const menu = (): HTMLElement => host.querySelector<HTMLElement>(".pl-model .dd-panel")!;
const active = (): string | null | undefined => menu().querySelector("[data-active] .dd-label")?.textContent;
const key = (target: Element, k: string): boolean => target.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const two = () => routerView({ models: { brain: A, fast: A, memory: null }, myModels: [{ ref: A, name: "Model A" }, { ref: OURS, name: "Ours" }] });

test("a click on an action while the model list is open leaves the typing to the question, not to the models", async () => {
  const e = fakeEngine(two());
  await mount(e);
  host.querySelector<HTMLButtonElement>(".pl-actions-btn")?.click();
  chip().click();
  const row = host.querySelector<HTMLElement>("#pl-actions-settings");
  row?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }) as unknown as Event);
  row?.click();
  expect([list().isOpen(), document.activeElement?.id]).toEqual([false, "query-input"]);
  expect(e.view.settings.models.brain).toBe(A);
});

test("the chip names the model in use; one click in its menu switches and closes it", async () => {
  const e = fakeEngine(two());
  await mount(e);
  expect(chip().textContent).toBe("Model A");
  chip().click();
  expect(list().row("Model A").getAttribute("aria-selected")).toBe("true");
  list().pick("Ours");
  await flush();
  expect(e.view.settings.models.brain).toBe(OURS);
  expect(chip().textContent).toBe("Ours");
  expect(list().isOpen()).toBe(false);
  expect(document.activeElement?.id).toBe("query-input");
});

test("a switch that failed keeps the menu open and says why", async () => {
  const e = fakeEngine(two());
  await mount(e);
  chip().click();
  e.down = true;
  list().pick("Ours");
  await flush();
  expect(list().isOpen()).toBe(true);
  expect(menu().querySelector('[role="alert"]')?.textContent).toContain("unreachable");
  expect(chip().textContent).toBe("Model A");
});

test("keyboard: find Switch model, arrows move, Escape closes only the menu", async () => {
  const e = fakeEngine(two());
  await mount(e);
  const input = host.querySelector<HTMLInputElement>("#query-input")!;
  input.value = "switch model";
  input.dispatchEvent(new window.Event("input"));
  key(input, "ArrowDown");
  key(input, "Enter");
  await flush();
  expect(list().isOpen()).toBe(true);
  expect(input.value).toBe("");
  expect(active()).toBe("Model A");
  pressKey("ArrowDown");
  expect(active()).toBe("Ours");
  pressKey("Escape");
  expect(list().isOpen()).toBe(false);
  expect(document.activeElement).toBe(input);
});

test("a click elsewhere closes the menu", async () => {
  await mount(fakeEngine(two()));
  chip().click();
  host.querySelector(".pl-body")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  expect(list().isOpen()).toBe(false);
});

test("a model without a key is shown but cannot be picked", async () => {
  const e = fakeEngine(routerView({ models: { brain: null, fast: null, memory: null }, myModels: [{ ref: OURS, name: "Ours" }] }, "missing"));
  await mount(e);
  chip().click();
  list().pick("Ours");
  await flush();
  expect(list().row("Ours").textContent).toContain("No key");
  expect(e.puts).toEqual([]);
});

test("nothing connected: no chip, and the command opens Settings", async () => {
  const v = routerView({ models: { brain: null, fast: null, memory: null } }, "missing");
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await mount(fakeEngine(v));
  expect(chip().closest<HTMLElement>(".pl-model")!.hidden).toBe(true);
  await sw.open();
  expect(opened).toBe(1);
  expect(list().isOpen()).toBe(false);
});

test("a mouse pick returns the keyboard to the input even when the click took the focus away", async () => {
  await mount(fakeEngine(two()));
  chip().click();
  (document.activeElement as HTMLElement).blur();
  list().pick("Ours");
  await flush();
  expect(document.activeElement?.id).toBe("query-input");
  chip().click();
  (document.activeElement as HTMLElement).blur();
  chip().click();
  expect(document.activeElement?.id).toBe("query-input");
});

test("each row has its mark, name, service and state, and the chip shows the mark of the model in use", async () => {
  await mount(fakeEngine(two()));
  chip().click();
  const row = list().row("Model A");
  expect([row.querySelector(".dd-note")?.textContent, row.querySelector(".dd-aside")?.textContent]).toEqual(["Router", "In use"]);
  expect([row, list().row("Ours"), chip()].map((e) => e.querySelector(".dd-lead > svg") !== null)).toEqual([true, true, true]);
  expect(menu().textContent).toContain("The conversation goes on, and the new model sees it.");
  expect(chip().title).toBe("Model A · Router. Click to switch.");
});

test("while it switches the menu stays open and busy, and a second pick does nothing", async () => {
  const e = fakeEngine(two());
  await mount(e);
  list().pick("Ours");
  expect([list().isOpen(), menu().querySelector('[aria-busy="true"]') !== null, chip().textContent]).toEqual([true, true, "Model A"]);
  list().pick("Ours");
  await flush();
  expect([list().isOpen(), menu().querySelector("[aria-busy]"), e.puts.length]).toEqual([false, null, 1]);
});

test("a switch that waits for a restart says so, also when the menu is opened again", async () => {
  const v = two();
  v.status.restartRequired = true;
  await mount(fakeEngine(v));
  list().pick("Ours");
  await flush();
  const said = (): string | null | undefined => menu().querySelector('[role="alert"]')?.textContent;
  expect([list().isOpen(), chip().textContent]).toEqual([true, "Ours"]);
  expect(said()).toContain("quit it from the menu bar");
  pressKey("Escape");
  chip().click();
  expect(said()).toContain("quit it from the menu bar");
});

test("the last row opens Settings and closes the menu", async () => {
  await mount(fakeEngine(two()));
  list().pick("Add or remove models…");
  expect([opened, list().isOpen(), document.activeElement?.id]).toEqual([1, false, "query-input"]);
});

test("Tab closes the menu and stops at the input", async () => {
  await mount(fakeEngine(two()));
  chip().click();
  expect(key(document.activeElement!, "Tab")).toBe(false);
  expect([list().isOpen(), document.activeElement?.id]).toEqual([false, "query-input"]);
});

test("a window that loses focus closes the menu; one that gets it reads the models again", async () => {
  const e = fakeEngine(two());
  await mount(e);
  chip().click();
  window.dispatchEvent(new window.Event("blur"));
  expect(list().isOpen()).toBe(false);
  e.view = routerView({ models: { brain: OURS, fast: OURS, memory: null }, myModels: [{ ref: OURS, name: "Ours" }] });
  window.dispatchEvent(new window.Event("focus"));
  await flush();
  expect([chip().textContent, list().labels()]).toEqual(["Ours", ["Ours", "Add or remove models…"]]);
});

test("a paused model is in the menu, says so and can't be picked", async () => {
  const v = two();
  v.settings.myModels![1]!.paused = true;
  const e = fakeEngine(v);
  await mount(e);
  chip().click();
  expect([list().row("Ours").querySelector(".dd-aside")?.textContent, list().row("Ours").getAttribute("aria-disabled")]).toEqual(["Paused", "true"]);
  list().pick("Ours");
  await flush();
  expect([e.view.settings.models.brain, e.puts]).toEqual([A, []]);
});
