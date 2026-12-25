import { expect, test } from "bun:test";
import { sampleView } from "./fixtures.test-util.js";
import { memorySection } from "./sections-memory.js";
import type { EngineSettings, MemorySwitches } from "./types.js";
import type { Callbacks } from "./ui-types.js";

function mount(memory: MemorySwitches) {
  const draft: EngineSettings = { ...sampleView().settings, memory: { ...memory, since: null } };
  const edits: EngineSettings[] = [];
  const cb: Callbacks = {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined, storeKey: () => undefined,
  };
  const el = memorySection(draft, cb)!;
  document.body.appendChild(el);
  return { el, edits };
}

test("two rows; without an answer both show off", () => {
  const { el } = mount({ facts: null, summaries: null });
  expect([...el.querySelectorAll(".field-label")].map((l) => l.textContent)).toStrictEqual(["Remember facts about me", "Summarise my days"]);
  expect([...el.querySelectorAll<HTMLInputElement>(".ds-switch")].map((s) => s.checked)).toStrictEqual([false, false]);
});

test("each switch says what it does", () => {
  const { el } = mount({ facts: null, summaries: null });
  const help = [...el.querySelectorAll(".ds-switch")].map((s) => el.querySelector(`#${s.getAttribute("aria-describedby")}`)?.textContent);
  expect(help).toEqual([expect.stringContaining("your name or your plans"), expect.stringContaining("Your AI gets your conversations")]);
});

test("a switch changes only its own answer", () => {
  const { el, edits } = mount({ facts: "on", summaries: null });
  el.querySelector<HTMLInputElement>('input[name="memory-summaries"]')!.click();
  el.querySelector<HTMLInputElement>('input[name="memory-facts"]')!.click();
  expect(edits.map((d) => d.memory)).toStrictEqual([
    { facts: "on", summaries: "on", since: null },
    { facts: "off", summaries: null, since: null },
  ]);
});
