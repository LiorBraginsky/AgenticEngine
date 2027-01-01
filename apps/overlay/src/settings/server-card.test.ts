import { expect, test } from "bun:test";
import { sampleView } from "./fixtures.test-util.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { drawServers } from "./server-card.test-util.js";
import type { EngineSettings } from "./types.js";

const endpointsSection = (draft: EngineSettings): HTMLElement => drawServers(draft, (mutate) => mutate(draft));

test("a server's tools switch is off by default; ticking it turns tools on, and a server with tools on shows the warning", () => {
  const draft = structuredClone(sampleView().settings);
  const first = endpointsSection(draft);
  const box = first.querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!;
  expect(box.checked).toBe(false);
  expect(first.querySelector('[data-note="tools-warning"]')).toBeNull();
  box.checked = true;
  box.dispatchEvent(new window.Event("change"));
  expect(draft.endpoints["ollama"]?.tools).toBe(true);
  const again = endpointsSection(draft);
  expect(again.querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!.checked).toBe(true);
  expect(again.querySelector('[data-note="tools-warning"]')?.textContent).toBe(TOOLS_WARNING);
});

test("a server's page shows its name, address, type and tools; a name that is taken or empty changes nothing", () => {
  const draft = structuredClone(sampleView().settings);
  draft.endpoints["studio"] = { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" };
  const card = (): HTMLElement => endpointsSection(draft).querySelector<HTMLElement>('[data-endpoint="studio"]')!;
  const labels = (): (string | null)[] => [...card().querySelectorAll(".field-label")].map((l) => l.textContent);
  expect(labels()).toEqual(["Name", "Server address", "Server type", "Tools"]);
  for (const taken of ["ollama", " "]) {
    const name = card().querySelector<HTMLInputElement>('[name="endpoint-name-studio"]')!;
    name.value = taken;
    name.dispatchEvent(new window.Event("change"));
    expect([name.value, Object.keys(draft.endpoints)]).toEqual(["studio", ["ollama", "studio"]]);
  }
  card().querySelector<HTMLButtonElement>('[name="endpoint-remove-studio"]')!.click();
  expect(Object.keys(draft.endpoints)).toEqual(["ollama"]);
});

test("unticking it turns tools off", () => {
  const draft = structuredClone(sampleView().settings);
  draft.endpoints["ollama"] = { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama", tools: true };
  const box = endpointsSection(draft).querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!;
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
    const input = endpointsSection(draft).querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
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
