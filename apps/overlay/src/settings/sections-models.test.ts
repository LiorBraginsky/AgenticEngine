/** Settings → Advanced → Custom model servers: the per-server tools switch. */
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

test("unticking it turns tools off", () => {
  const draft = structuredClone(sampleView().settings);
  draft.endpoints["ollama"] = { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama", tools: true };
  const box = endpointsSection(draft, harness(draft)).querySelector<HTMLInputElement>('input[name="endpoint-tools-ollama"]')!;
  box.checked = false;
  box.dispatchEvent(new window.Event("change"));
  expect(draft.endpoints["ollama"]?.tools).toBe(false);
});
