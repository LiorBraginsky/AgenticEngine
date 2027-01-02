import { afterEach, beforeEach, expect, test } from "bun:test";
import { DEFAULT_APPEARANCE } from "../appearance/prefs.js";
import { CHOSEN_COLOR } from "../appearance/color.test-util.js";
import { pillSection } from "./sections-appearance.js";
import { look } from "./pages/look.js";
import { sampleView } from "./fixtures.test-util.js";
import type { SettingsController } from "./controller.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const shared = globalThis as { localStorage?: Pick<Storage, "getItem"> };
const realStorage = shared.localStorage;
let host: HTMLElement | null = null;
beforeEach(() => { shared.localStorage = { getItem: () => null }; });
afterEach(() => {
  if (realStorage === undefined) delete shared.localStorage;
  else shared.localStorage = realStorage;
  host?.remove();
  host = null;
  delete document.documentElement.dataset["theme"];
  document.getElementById("window-look")?.remove();
});

function mount(settings: EngineSettings, open?: Callbacks["open"]) {
  const saved = structuredClone(settings);
  let draft = settings;
  const edit = (m: (d: EngineSettings) => void): void => {
    draft = structuredClone(draft);
    m(draft);
    paint();
  };
  const cb: Callbacks = { edit, undo: () => undefined, discard: () => undefined, copy: () => undefined, ...(open ? { open } : {}) };
  const page = host = document.createElement("div");
  const cards = document.createElement("div");
  page.append(cards);
  document.body.appendChild(page);
  const controller = { edit, draft: () => draft, unsaved: () => !Bun.deepEquals(draft, saved) } as unknown as SettingsController;
  const hooks = look.mount!(page, { api: { fetchFn: () => Promise.reject(new Error("not asked")), baseUrl: "", token: "" }, head: page, open: () => undefined, rename: () => undefined, controller: () => controller });
  function paint(): void {
    hooks.onDraft!(draft);
    cards.replaceChildren(pillSection(draft, cb));
  }
  paint();
  return {
    draft: () => draft,
    radio: (name: string) => page.querySelector<HTMLInputElement>(`input[name=${name}]:checked`)?.value,
    pick(name: string, value: string): void {
      const input = page.querySelector<HTMLInputElement>(`input[name=${name}][value=${value}]`)!;
      input.checked = true;
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    },
    spots: () => [...page.querySelectorAll<HTMLButtonElement>("button[data-place]")],
    spot: (name: string) => page.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!,
    chosen: () => [...page.querySelectorAll('[data-place][aria-pressed="true"]')].map((s) => s.getAttribute("aria-label")),
    pill: () => page.querySelector<HTMLElement>("#voice-pill")!,
    at: () => ["--lk-x", "--lk-y"].map((name) => page.querySelector<HTMLElement>("#voice-pill")!.style.getPropertyValue(name)),
    hint: () => page.querySelector("#look-place-hint")!.textContent,
  };
}

test("no saved appearance: like macOS, the pill top right, six places offered and one of them chosen", () => {
  const m = mount(sampleView().settings);
  expect(m.radio("theme")).toBe("system");
  expect(m.spots().map((s) => s.title)).toEqual(["Top left", "Top centre", "Top right", "Bottom left", "Bottom centre", "Bottom right"]);
  expect([m.chosen(), m.at(), m.hint()]).toEqual([["Top right"], ["1", "0"], "Click a dashed spot to move the voice pill there. Or drag it on the screen."]);
});

test("a spot puts that place in the draft and nothing else, and the pill of the preview goes there", () => {
  const s = sampleView().settings;
  s.appearance = { theme: "light", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "compact" }, color: CHOSEN_COLOR };
  const before = structuredClone(s);
  const m = mount(s);
  m.spot("Bottom centre").focus();
  m.spot("Bottom centre").click();
  expect(m.draft()).toEqual({ ...before, appearance: { ...before.appearance!, pill: { position: "bottom-center", custom: { x: 0.25, y: 0.5 }, style: "compact" } } });
  expect([m.chosen(), m.at(), document.activeElement === m.spot("Bottom centre")]).toEqual([["Bottom centre"], ["0.5", "1"], true]);
});

test("a dragged place shows where it stands, with no spot chosen; one line saved by an older Engine stays in the file, has no choice here and no look of its own", () => {
  const s = sampleView().settings;
  s.appearance = { theme: "light", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "compact" }, color: CHOSEN_COLOR };
  const m = mount(s);
  expect([m.chosen(), m.at(), m.hint()]).toEqual([[], ["0.25", "0.5"], "You dragged the voice pill here. Click a dashed spot to move it there."]);
  m.pick("theme", "dark");
  expect(m.draft().appearance).toEqual({ theme: "dark", pill: { position: "custom", custom: { x: 0.25, y: 0.5 }, style: "compact" }, color: CHOSEN_COLOR });
  expect([m.at(), m.pill().dataset["style"], host!.textContent?.includes("One line")]).toStrictEqual([["0.25", "0.5"], undefined, false]);
});

test("changing the theme keeps the chosen colour and shows before it is saved", () => {
  const s = sampleView().settings;
  s.appearance = { ...DEFAULT_APPEARANCE, color: CHOSEN_COLOR };
  const m = mount(s);
  m.pick("theme", "dark");
  expect(m.draft().appearance).toEqual({ ...DEFAULT_APPEARANCE, theme: "dark", color: CHOSEN_COLOR });
  expect(document.documentElement.dataset["theme"]).toBe("dark");
});

test("the row says who Engine is now, opens the page of looks, and the small preview wears the same", () => {
  const s = sampleView().settings;
  s.presence = { mode: "orb", character: "mage" };
  const opened: string[] = [];
  const m = mount(s, (page) => opened.push(page));
  const row = document.querySelector<HTMLButtonElement>('[data-setting="presence"]')!;
  expect([row.querySelector(".ds-press-sub")!.textContent, m.pill().querySelector("img")!.src.includes("/mage/")]).toEqual(["Pixel mage", true]);
  row.click();
  expect(opened).toEqual(["presence"]);
});
