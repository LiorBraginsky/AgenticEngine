import { afterEach, expect, test } from "bun:test";
import { claudeCodeSection } from "./sections-claude-code.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });

function mount(draft: EngineSettings) {
  const edits: { d: EngineSettings; rerender: boolean | undefined }[] = [];
  const cb: Callbacks = {
    edit: (m, rerender) => { const d = structuredClone(draft); m(d); edits.push({ d, rerender }); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined, storeKey: () => undefined,
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  host.append(claudeCodeSection(draft, cb));
  const input = host.querySelector<HTMLInputElement>("input[name=claude-code-folder]")!;
  const type = (v: string) => { input.value = v; input.dispatchEvent(new window.Event("input", { bubbles: true })); };
  return { edits, input, type };
}

test("an engine without the setting shows an empty folder (Engine's own workspace)", () => {
  const m = mount(sampleView().settings);
  expect(m.input.value).toBe("");
  expect(m.input.placeholder).toContain("/Users/");
  expect(host!.querySelector("[data-section=claude-code]")).not.toBeNull();
});

test("typing a folder saves it as typed (a space mid-name is kept), without re-rendering the field", () => {
  const m = mount(sampleView().settings);
  m.type("/Users/me/My ");
  expect(m.edits.at(-1)!.d.claudeCode).toEqual({ folder: "/Users/me/My " });
  expect(m.edits.at(-1)!.rerender).toBe(false);
});

test("clearing the field goes back to Engine's own workspace (null)", () => {
  const m = mount({ ...sampleView().settings, claudeCode: { folder: "/Users/me/app" } });
  expect(m.input.value).toBe("/Users/me/app");
  m.type("   ");
  expect(m.edits.at(-1)!.d.claudeCode).toEqual({ folder: null });
});

test("other claudeCode keys from a newer engine are kept", () => {
  const draft = { ...sampleView().settings, claudeCode: { folder: null, later: 1 } as EngineSettings["claudeCode"] };
  const m = mount(draft);
  m.type("/Users/me/x");
  expect(m.edits.at(-1)!.d.claudeCode).toEqual({ folder: "/Users/me/x", later: 1 } as EngineSettings["claudeCode"]);
});
