import { afterEach, expect, test } from "bun:test";
import { lookSection, pillSection } from "./sections-appearance.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });

function mount(draft: EngineSettings) {
  const view = sampleView();
  const edits: EngineSettings[] = [];
  const cb: Callbacks = {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined, storeKey: () => undefined,
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  host.append(lookSection(view, draft, cb), pillSection(view, draft, cb));
  const sel = (name: string) => host!.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
  const choose = (name: string, value: string) => {
    sel(name).value = value;
    sel(name).dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  return { edits, sel, choose };
}

const values = (s: HTMLSelectElement) => [...s.options].map((o) => o.value);

test("no saved appearance: system theme, pill top right with captions, no dragged place offered", () => {
  const m = mount(sampleView().settings);
  expect(m.sel("theme").value).toBe("system");
  expect(m.sel("pill-position").value).toBe("top-right");
  expect(m.sel("pill-style").value).toBe("captions");
  expect(values(m.sel("pill-position"))).not.toContain("custom");
  expect(values(m.sel("pill-position"))).toHaveLength(6);
});

test("picking a point puts the whole appearance object in the draft", () => {
  const m = mount(sampleView().settings);
  m.choose("pill-position", "bottom-left");
  expect(m.edits.at(-1)?.appearance).toEqual({ theme: "system", pill: { position: "bottom-left", custom: null, style: "captions" } });
  m.choose("theme", "dark");
  expect(m.edits.at(-1)?.appearance?.theme).toBe("dark");
});

test("after a drag the dragged place is offered and kept when the style changes", () => {
  const s = sampleView().settings;
  s.appearance = { theme: "light", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "captions" } };
  const m = mount(s);
  expect(m.sel("pill-position").value).toBe("custom");
  m.choose("pill-style", "compact");
  expect(m.edits.at(-1)?.appearance).toEqual({ theme: "light", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "compact" } });
});
