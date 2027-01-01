import { expect, test } from "bun:test";
import { sampleView } from "./fixtures.test-util.js";
import { screenSection } from "./sections-screen.js";
import type { EngineSettings } from "./types.js";

function mount(seeScreen?: boolean) {
  const draft: EngineSettings = { ...sampleView().settings, ...(seeScreen === undefined ? {} : { seeScreen }) };
  const edits: EngineSettings[] = [];
  const el = screenSection(draft, {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined,
  });
  document.body.appendChild(el);
  return { edits, line: el.querySelector(".field-text > .hint")?.textContent, input: el.querySelector<HTMLInputElement>('input[name="see-screen"]')! };
}

test("seeing the screen is on until the person turns it off", () => {
  expect([mount().input.checked, mount(true).input.checked, mount(false).input.checked]).toStrictEqual([true, true, false]);
});

test("the line in sight covers going on about the window, not only the first ask", () => {
  expect(mount().line).toBe("Reads the window you talk about");
});

test("the switch changes only seeing", () => {
  const { edits, input } = mount();
  input.click();
  expect(edits).toStrictEqual([{ ...sampleView().settings, seeScreen: false }]);
});
