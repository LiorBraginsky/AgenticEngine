import { afterEach, expect, test } from "bun:test";
import { defaultColor, type ColorPref, type WindowFill } from "@agentic/contracts";
import { CHOSEN_COLOR } from "../appearance/color.test-util.js";
import { PRESETS, swatch } from "../appearance/color.js";
import { DEFAULT_APPEARANCE, parseAppearance } from "../appearance/prefs.js";
import { mountColorPicker } from "./color-picker.js";
import { createSettingsController } from "./controller.js";
import { revisioned } from "./fixtures.test-util.js";

let hosts: HTMLElement[] = [];
afterEach(() => { for (const host of hosts) host.remove(); hosts = []; });

function host(): HTMLElement {
  const el = document.createElement("section");
  hosts.push(el);
  document.body.append(el);
  return el;
}

const fire = (on: Element, type: string): boolean => on.dispatchEvent(new window.Event(type, { bubbles: true }));

function controls(root: HTMLElement) {
  const labelled = <T extends HTMLElement>(selector: string, name: string): T =>
    [...root.querySelectorAll<T>(selector)].find((el) => (el.getAttribute("aria-label") ?? el.closest("label")?.textContent) === name)!;
  const slider = (name: string) => labelled<HTMLInputElement>("input[type=range]", name);
  const radio = (group: string, name: string) => [...labelled("[role=radiogroup]", group).querySelectorAll("input")].find((i) => i.closest("label")?.textContent === name)!;
  const pick = (input: HTMLInputElement): void => { input.checked = !input.checked; fire(input, "change"); };
  const slide = (name: string, value: number): void => { slider(name).value = String(value); fire(slider(name), "input"); };
  return {
    slider,
    slide,
    letGo: (name: string) => fire(slider(name), "change"),
    radio,
    pick,
    everywhere: root.querySelector<HTMLInputElement>("[role=switch]")!,
    preset: (name: string) => labelled<HTMLButtonElement>("button", name),
    dots: () => [...root.querySelectorAll<HTMLButtonElement>('.wc-field [role="slider"]')].filter((dot) => !dot.hidden),
    chosen: (group: string) => [...labelled("[role=radiogroup]", group).querySelectorAll("input")].filter((i) => i.checked).map((i) => i.closest("label")!.textContent),
    shown: (el: HTMLElement) => el.closest("[hidden]") === null,
    named: (name: string) => [...root.querySelectorAll("span")].some((s) => s.textContent === name),
  };
}

function mount(value: ColorPref = defaultColor()) {
  const root = host();
  const previews: ColorPref[] = [];
  const commits: ColorPref[] = [];
  const picker = mountColorPicker(root, { value, onPreview: (color) => previews.push(color), onCommit: (color) => commits.push(color) });
  return { ...controls(root), root, picker, previews, commits };
}

const dotsOf = (name: string) => [...PRESETS.find((p) => p.name === name)!.dots];
const filled = (name: string): WindowFill => ({ dots: dotsOf(name), intensity: 0.8, grain: 0.2 });
const everywhereIn = (name: string): ColorPref => ({ ...defaultColor(), fills: { ...defaultColor().fills, windows: filled(name) } });

test("picking a preset is one save of the colour alone: the inner panel stays unchosen and shows Glass", () => {
  const m = mount();
  expect([m.chosen("Inner panel"), m.named("Graphite")]).toEqual([["Glass"], true]);
  m.preset("Reef").click();
  expect(m.commits).toEqual([everywhereIn("Reef")]);
  expect(m.commits[0]!.panel.kind).toBeNull();
  expect([m.chosen("Inner panel"), m.named("Reef"), m.preset("Reef").getAttribute("aria-pressed")]).toEqual([["Glass"], true, "true"]);
  m.preset("Reef").click();
  expect(m.commits).toHaveLength(1);
});

test("a colour that is no preset is Your own, and a grey one is Graphite whatever its hue", () => {
  const own = everywhereIn("Sky");
  own.fills.windows.dots[0] = { h: 240, s: 0.5 };
  const m = mount(own);
  expect([m.named("Your own"), m.named("Sky")]).toEqual([true, false]);
  own.fills.windows.dots[0] = { h: 100, s: 0.05 };
  m.picker.show(own);
  expect([m.named("Graphite"), m.preset("Graphite").getAttribute("aria-pressed")]).toEqual([true, "true"]);
});

test("Graphite has an intensity and a grain to change, like a colour", () => {
  const m = mount();
  expect([m.slider("Intensity").disabled, m.slider("Grain").disabled]).toEqual([false, false]);
  m.slide("Intensity", 40);
  m.letGo("Intensity");
  expect(m.commits.map((c) => c.fills.windows)).toEqual([{ ...filled("Graphite"), intensity: 0.4 }]);
});

test("a slider previews every step, is saved once when let go, and says its value", () => {
  const m = mount(everywhereIn("Coral"));
  const before = m.previews.length;
  m.slide("Intensity", 60);
  m.slide("Intensity", 35);
  expect(m.previews.slice(before).map((c) => c.fills.windows.intensity)).toEqual([0.6, 0.35]);
  expect([m.commits.length, m.picker.busy(), m.slider("Intensity").getAttribute("aria-valuetext")]).toEqual([0, true, "35%"]);
  m.letGo("Intensity");
  expect(m.commits.map((c) => c.fills.windows)).toEqual([{ ...filled("Coral"), intensity: 0.35 }]);
  m.slide("Grain", 90);
  m.letGo("Grain");
  expect(m.commits[1]!.fills.windows).toEqual({ ...filled("Coral"), intensity: 0.35, grain: 0.9 });
  expect(m.picker.busy()).toBe(false);
});

test("a key held on a slider is saved once, when it is let go", () => {
  const m = mount(everywhereIn("Coral"));
  fire(m.slider("Intensity"), "keydown");
  for (const at of [79, 78, 77]) {
    m.slide("Intensity", at);
    m.letGo("Intensity");
  }
  expect([m.commits.length, m.previews.at(-1)!.fills.windows.intensity]).toEqual([0, 0.77]);
  fire(m.slider("Intensity"), "keyup");
  expect(m.commits.map((c) => c.fills.windows.intensity)).toEqual([0.77]);
});

test("a slider left with a key still down saves what it shows, and the pointer moves it as before", () => {
  const m = mount(everywhereIn("Coral"));
  const intensity = m.slider("Intensity");
  fire(intensity, "keydown");
  m.slide("Intensity", 79);
  m.letGo("Intensity");
  fire(intensity, "blur");
  expect(m.commits.map((c) => c.fills.windows.intensity)).toEqual([0.79]);
  m.slide("Intensity", 40);
  m.letGo("Intensity");
  expect(m.commits.map((c) => c.fills.windows.intensity)).toEqual([0.79, 0.4]);
});

test("a slider brought back to where it was leaves nothing to save", () => {
  const m = mount(everywhereIn("Coral"));
  m.slide("Intensity", 60);
  m.slide("Intensity", 80);
  expect(m.picker.busy()).toBe(false);
  m.letGo("Intensity");
  expect(m.commits).toEqual([]);
});

test("a new value from outside keeps the controls, the focus and the change under way", () => {
  const m = mount(everywhereIn("Coral"));
  const dot = m.dots()[0]!;
  dot.focus();
  m.picker.show(everywhereIn("Sky"));
  expect([m.dots()[0] === dot, document.activeElement === dot, m.named("Sky")]).toEqual([true, true, true]);
  m.slide("Intensity", 10);
  m.picker.show({ ...everywhereIn("Moss"), panel: { ...defaultColor().panel, kind: "off" } });
  expect(m.slider("Intensity").value).toBe("10");
  m.letGo("Intensity");
  expect(m.commits).toEqual([{ ...defaultColor(), panel: { ...defaultColor().panel, kind: "off" }, fills: { ...defaultColor().fills, windows: { ...filled("Moss"), intensity: 0.1 } } }]);
});

test("a colour of its own per kind: the first time every kind starts with the one all had", () => {
  const m = mount(everywhereIn("Reef"));
  expect(m.shown(m.radio("Which windows", "Cards"))).toBe(false);
  m.pick(m.everywhere);
  const reef = filled("Reef");
  expect(m.commits).toEqual([{ ...defaultColor(), same: false, fills: { windows: reef, palette: reef, pill: reef, cards: reef } }]);
  expect([m.shown(m.radio("Which windows", "Cards")), m.chosen("Which windows")]).toEqual([true, ["Windows"]]);
  m.pick(m.radio("Which windows", "Cards"));
  expect(m.commits).toHaveLength(1);
  m.preset("Amber").click();
  expect(m.commits[1]!.fills).toEqual({ windows: reef, palette: reef, pill: reef, cards: filled("Amber") });
});

test("every kind shows its own colour beside its name", () => {
  const m = mount(CHOSEN_COLOR);
  const beside = (name: string): string => m.radio("Which windows", name).closest("label")!.querySelector("i")!.style.getPropertyValue("--wc-fill");
  const { windows, palette, pill, cards } = CHOSEN_COLOR.fills;
  const names = ["Windows", "Palette", "Voice pill", "Cards"];
  expect(names.map(beside)).toEqual([windows, palette, pill, cards].map(({ dots }) => swatch(dots)));
  m.pick(m.radio("Which windows", "Cards"));
  m.preset("Amber").click();
  expect(names.map(beside)).toEqual([windows, palette, pill, filled("Amber")].map(({ dots }) => swatch(dots)));
});

test("the switch changes nothing but itself once a kind has a colour of its own", () => {
  const m = mount(CHOSEN_COLOR);
  m.pick(m.everywhere);
  expect(m.commits[0]).toEqual({ ...CHOSEN_COLOR, same: true });
  m.pick(m.everywhere);
  expect(m.commits[1]).toEqual(CHOSEN_COLOR);
});

test("the inner panel shown is that of the kind being edited, and its own controls follow it", () => {
  const m = mount({ ...defaultColor(), same: false, fills: { ...defaultColor().fills, palette: filled("Sky") } });
  expect([m.chosen("Inner panel"), m.shown(m.slider("Depth"))]).toEqual([["Glass"], true]);
  m.pick(m.radio("Which windows", "Palette"));
  expect([m.chosen("Inner panel"), m.shown(m.slider("Depth")), m.shown(m.preset("Sky panel"))]).toEqual([["Glass"], true, false]);
  m.slide("Depth", 90);
  m.letGo("Depth");
  expect(m.commits.at(-1)!.panel).toEqual({ kind: null, depth: 0.9, dot: { h: 255, s: 0 } });
  m.pick(m.radio("Inner panel", "Solid"));
  expect([m.shown(m.slider("Depth")), m.preset("Graphite panel").getAttribute("aria-pressed")]).toEqual([false, "true"]);
  m.preset("Sky panel").click();
  expect(m.commits.at(-1)!.panel).toEqual({ kind: "solid", depth: 0.9, dot: { h: 240, s: 0.75 } });
  m.pick(m.radio("Which windows", "Voice pill"));
  expect(m.chosen("Inner panel")).toEqual(["Solid"]);
});

async function inSettings() {
  const engine = revisioned();
  const root = host();
  const painted: ColorPref[] = [];
  const page = mountColorPicker(root, {
    value: defaultColor(),
    onPreview: (color) => painted.push(color),
    onCommit: (color) => controller.edit((d) => { d.appearance = { ...parseAppearance(d.appearance), color }; }),
  });
  const saved: ColorPref[] = [];
  const controller = createSettingsController({
    api: { fetchFn: engine.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 },
    root: host(),
    onDraft: (draft) => page.show(parseAppearance(draft.appearance).color),
    onSaved: (settings) => saved.push(parseAppearance(settings.appearance).color),
  });
  await controller.load();
  return { ...controls(root), engine, controller, saved, painted };
}

test("one gesture is one save and one Undo, and Undo shows in the picker and the window", async () => {
  const m = await inSettings();
  m.preset("Coral").click();
  await m.controller.flush();
  for (const at of [70, 50, 30]) m.slide("Intensity", at);
  m.letGo("Intensity");
  expect(m.controller.unsaved()).toBe(true);
  await m.controller.flush();
  expect([m.engine.puts.length, m.controller.unsaved()]).toEqual([2, false]);
  expect(m.saved.at(-1)!.fills.windows).toEqual({ ...filled("Coral"), intensity: 0.3 });
  expect(m.controller.undo()).toBe(true);
  expect([m.slider("Intensity").value, m.painted.at(-1)!.fills.windows.intensity]).toEqual(["80", 0.8]);
  await m.controller.flush();
  expect(m.controller.undo()).toBe(true);
  await m.controller.flush();
  expect([m.named("Graphite"), m.saved.at(-1)]).toEqual([true, defaultColor()]);
});

test("a colour chosen elsewhere shows after a reload, and a reload during a gesture does not end it", async () => {
  const m = await inSettings();
  const elsewhere = (color: ColorPref): void => m.engine.set({ ...m.engine.get(), appearance: { ...DEFAULT_APPEARANCE, theme: "dark", color } });
  elsewhere(everywhereIn("Moss"));
  await m.controller.load();
  expect(m.named("Moss")).toBe(true);
  m.slide("Grain", 55);
  elsewhere(everywhereIn("Rose"));
  await m.controller.load();
  expect([m.named("Rose"), m.slider("Grain").value]).toEqual([true, "55"]);
  m.letGo("Grain");
  await m.controller.flush();
  expect(m.engine.get().appearance).toEqual({ ...DEFAULT_APPEARANCE, theme: "dark", color: { ...defaultColor(), fills: { ...defaultColor().fills, windows: { ...filled("Rose"), grain: 0.55 } } } });
});
