import { afterEach, expect, test } from "bun:test";
import { A, OURS, fakeEngine, flush, routerView, type FakeEngine } from "../settings/my-models.test-util.js";
import { mountModelSwitch, type ModelSwitch } from "./model-switch.js";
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

const chip = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".ms-chip")!;
const menu = (): HTMLElement => host.querySelector<HTMLElement>(".ms-menu")!;
const item = (ref: string): HTMLButtonElement => menu().querySelector<HTMLButtonElement>(`[data-model="${ref}"]`)!;
const key = (target: Element, k: string): boolean => target.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const two = () => routerView({ models: { brain: A, fast: A, memory: null }, myModels: [{ ref: A, name: "Model A" }, { ref: OURS, name: "Ours" }] });

test("the chip names the model in use; one click in its menu switches and closes it", async () => {
  const e = fakeEngine(two());
  await mount(e);
  expect(chip().textContent).toBe("Model A");
  chip().click();
  expect(item(A).getAttribute("aria-checked")).toBe("true");
  item(OURS).click();
  await flush();
  expect(e.view.settings.models.brain).toBe(OURS);
  expect(chip().textContent).toBe("Ours");
  expect(menu().hidden).toBe(true);
  expect(document.activeElement?.id).toBe("query-input");
});

test("a switch that failed keeps the menu open and says why", async () => {
  const e = fakeEngine(two());
  await mount(e);
  chip().click();
  e.down = true;
  item(OURS).click();
  await flush();
  expect(menu().hidden).toBe(false);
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
  expect(menu().hidden).toBe(false);
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(item(A));
  key(item(A), "ArrowDown");
  expect(document.activeElement).toBe(item(OURS));
  key(item(OURS), "Escape");
  expect(menu().hidden).toBe(true);
  expect(document.activeElement).toBe(input);
});

test("a click elsewhere closes the menu", async () => {
  await mount(fakeEngine(two()));
  chip().click();
  host.querySelector(".pl-body")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  expect(menu().hidden).toBe(true);
});

test("a model without a key is shown but cannot be picked", async () => {
  const e = fakeEngine(routerView({ models: { brain: null, fast: null, memory: null }, myModels: [{ ref: OURS, name: "Ours" }] }, "missing"));
  await mount(e);
  chip().click();
  item(OURS).click();
  await flush();
  expect(item(OURS).textContent).toContain("No key");
  expect(e.puts).toEqual([]);
});

test("nothing connected: no chip, and the command opens Settings", async () => {
  const v = routerView({ models: { brain: null, fast: null, memory: null } }, "missing");
  v.status.keys = v.status.keys.map((k) => ({ ...k, state: "missing" as const }));
  await mount(fakeEngine(v));
  expect(chip().hidden).toBe(true);
  await sw.open();
  expect(opened).toBe(1);
  expect(menu().hidden).toBe(true);
});

test("a mouse pick returns the keyboard to the input even when the click took the focus away", async () => {
  await mount(fakeEngine(two()));
  chip().click();
  (document.activeElement as HTMLElement).blur();
  item(OURS).click();
  await flush();
  expect(document.activeElement?.id).toBe("query-input");
  chip().click();
  (document.activeElement as HTMLElement).blur();
  chip().click();
  expect(document.activeElement?.id).toBe("query-input");
});
