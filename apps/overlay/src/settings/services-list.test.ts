import { afterEach, expect, test } from "bun:test";
import { A, LOCAL, routerView } from "./my-models.test-util.js";
import { createMacRow } from "./mac-row.js";
import { servicesSection } from "./services-list.js";
import type { SettingsView } from "./types.js";
import type { UiState } from "./ui-types.js";

const host = document.createElement("div");
let stored: string[][] = [];
let ui: UiState;
let view: SettingsView;
afterEach(() => host.remove());

const cb = { edit: () => {}, undo: () => {}, discard: () => {}, copy: () => {}, storeKey: (...args: string[]) => { stored.push(args); }, mac: createMacRow() };
const paint = (): void => host.replaceChildren(servicesSection(view, ui, cb));

function show(): void {
  view = routerView({ models: { brain: A, fast: null, memory: null }, myModels: [{ ref: A, name: "A" }, { ref: LOCAL, name: "Local" }] });
  view.keyEntry = true;
  ui = { conn: "connected", saving: false, dirty: false, issues: [], toast: null, keyNotes: {}, hotkeyNotes: {} };
  stored = [];
  document.body.appendChild(host);
  paint();
}

const button = (service: string): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`[data-service="${service}"] button`)!;
const input = (): HTMLInputElement | null => host.querySelector<HTMLInputElement>("input");

test("one list: every service and every key once, each with one button", () => {
  show();
  const rows = [...host.querySelectorAll<HTMLElement>("[data-service]")];
  expect(rows.map((r) => [r.dataset["service"], [...r.querySelectorAll("button")].map((b) => b.textContent)])).toEqual([
    ["Claude", ["Change key"]], ["Router", ["Change key"]], ["Google", ["Connect"]], ["On this Mac", ["Manage"]],
  ]);
  expect(rows.flatMap((r) => r.dataset["key"] ?? [])).toHaveLength(view.status.keys.length);
  expect(host.querySelector("code")).toBeNull();
});

test("Change key opens a field in that row; the key goes out once and never stays on the page", () => {
  show();
  button("Router").click();
  expect(input()?.closest<HTMLElement>("[data-service]")?.dataset["service"]).toBe("Router");
  expect([input()?.type, document.activeElement === input()]).toEqual(["password", true]);
  input()!.value = "  not a real one  ";
  input()!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }) as unknown as Event);
  expect(stored).toEqual([["ROUTER", "compat:router", "not a real one"]]);
  expect(input()).toBeNull();
  expect(document.activeElement).toBe(button("Router"));
});

test("a repaint keeps what is being typed; another row, Cancel and Escape close it; an empty field asks for a key", () => {
  show();
  button("Router").click();
  input()!.value = "half";
  paint();
  expect(input()?.value).toBe("half");
  button("Google").click();
  expect([host.querySelectorAll("input").length, input()?.name, input()?.value]).toEqual([1, "key-GOOGLE_API_KEY", ""]);
  host.querySelector<HTMLButtonElement>('[data-action="store-key"]')!.click();
  expect([stored, host.querySelector('[data-note="key"]')?.textContent, input()?.name]).toEqual([[], "Paste a key first.", "key-GOOGLE_API_KEY"]);
  input()!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event);
  expect([input(), document.activeElement === button("Google")]).toEqual([null, true]);
  button("Google").click();
  expect(button("Google").textContent).toBe("Cancel");
  button("Google").click();
  expect(input()).toBeNull();
});
