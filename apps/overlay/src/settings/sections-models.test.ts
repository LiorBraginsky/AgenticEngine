import { expect, test } from "bun:test";
import { sampleView } from "./fixtures.test-util.js";
import { TOOLS_WARNING } from "./provider-setup.js";
import { endpointsSection } from "./sections-models.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

function harness(draft: EngineSettings) {
  const cb: Callbacks = {
    edit: (mutate) => mutate(draft),
    undo: () => {},
    discard: () => {},
    copy: () => {},
    storeKey: () => {},
  };
  return cb;
}

test("a server's tools switch is off by default; ticking it turns tools on, and a server with tools on shows the warning", () => {
  const draft = structuredClone(sampleView().settings);
  const first = endpointsSection(draft, harness(draft));
  const box = first.querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!;
  expect(box.checked).toBe(false);
  expect(first.querySelector('[data-note="tools-warning"]')).toBeNull();
  box.checked = true;
  box.dispatchEvent(new window.Event("change"));
  expect(draft.endpoints["ollama"]?.tools).toBe(true);
  const again = endpointsSection(draft, harness(draft));
  expect(again.querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!.checked).toBe(true);
  expect(again.querySelector('[data-note="tools-warning"]')?.textContent).toBe(TOOLS_WARNING);
});

test("a server is one line with its address; Edit opens its settings, a new one opens by itself, and a rename keeps it open", () => {
  const draft = structuredClone(sampleView().settings);
  const opened = new Set<string>();
  const draw = (): HTMLElement => endpointsSection(draft, harness(draft), opened);
  const details = (el: HTMLElement, name: string): HTMLElement => el.querySelector<HTMLElement>(`[data-endpoint="${name}"] .endpoint-details`)!;
  const first = draw();
  expect(first.querySelector('[data-endpoint="ollama"]')?.textContent).toStartWith("ollamahttp://127.0.0.1:11434/v1Edit");
  expect(details(first, "ollama").hidden).toBe(true);
  first.querySelector<HTMLButtonElement>('button[name="endpoint-edit-ollama"]')!.click();
  expect(details(first, "ollama").hidden).toBe(false);
  first.querySelector<HTMLButtonElement>('[data-action="add-endpoint"]')!.click();
  const name = first.querySelector<HTMLInputElement>('input[name="endpoint-name-ollama"]')!;
  name.value = "studio";
  name.dispatchEvent(new window.Event("change"));
  const again = draw();
  expect([details(again, "studio").hidden, details(again, "endpoint-1").hidden]).toEqual([false, false]);
});

test("unticking it turns tools off", () => {
  const draft = structuredClone(sampleView().settings);
  draft.endpoints["ollama"] = { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama", tools: true };
  const box = endpointsSection(draft, harness(draft)).querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!;
  box.checked = false;
  box.dispatchEvent(new window.Event("change"));
  expect(draft.endpoints["ollama"]?.tools).toBe(false);
});

test("my models follow their server: a rename keeps them, tools off or a new address takes the tools away", () => {
  const draft = structuredClone(sampleView().settings);
  draft.endpoints = { router: { baseUrl: "https://router.example/v1", profile: "generic", tools: true } };
  const ref = "openai-compat:maker/a@router";
  const listed = [{ ref, name: "A", tools: true }];
  const change = (name: string, set: (i: HTMLInputElement) => void, type: string): void => {
    const input = endpointsSection(draft, harness(draft)).querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    set(input);
    input.dispatchEvent(new window.Event(type));
  };
  draft.myModels = listed;
  change("endpoint-tools-router", (i) => { i.checked = false; }, "change");
  expect(draft.myModels).toEqual([{ ref, name: "A" }]);
  draft.myModels = listed;
  change("endpoint-url-router", (i) => { i.value = "https://other.example/v1"; }, "input");
  expect(draft.myModels).toEqual([{ ref, name: "A" }]);
  change("endpoint-name-router", (i) => { i.value = "mine"; }, "change");
  expect(draft.myModels).toEqual([{ ref: "openai-compat:maker/a@mine", name: "A" }]);
});
