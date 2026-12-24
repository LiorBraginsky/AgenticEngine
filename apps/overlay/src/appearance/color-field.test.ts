import { afterEach, expect, test } from "bun:test";
import type { ColorDot } from "@agentic/contracts";
import { colorField } from "./color-field.js";
import { hueOf } from "./color.js";

let field: ReturnType<typeof colorField> | undefined;
afterEach(() => { field?.el.remove(); });

const SKY: ColorDot = { h: 240, s: 0.75 };
const ROSE: ColorDot = { h: 5, s: 0.75 };
const WIDE = { left: 100, top: 50, width: 434, height: 134 };
const MIDDLE = { x: 317, y: 117 };

function mount(start: ColorDot[]) {
  let kept = start;
  const seen: { previews: ColorDot[][]; commits: ColorDot[][]; cancels: number } = { previews: [], commits: [], cancels: 0 };
  const f = (field = colorField({
    onPreview: (dots) => { seen.previews.push(dots); f.show(dots); },
    onCommit: (dots) => { seen.commits.push(dots); kept = dots; f.show(dots); },
    onCancel: () => { seen.cancels += 1; f.show(kept); },
  }));
  f.show(start);
  document.body.append(f.el);
  const area = f.el.querySelector<HTMLElement>(".wc-field")!;
  area.getBoundingClientRect = () => WIDE as DOMRect;
  const dots = () => [...f.el.querySelectorAll<HTMLButtonElement>('[role="slider"]')].filter((dot) => !dot.hidden);
  const titleBar = { height: 0 };
  const pointer = (type: string, x: number, y: number, over: { on?: Element; id?: number; button?: number } = {}) =>
    (over.on ?? area).dispatchEvent(new window.PointerEvent(type, { bubbles: true, screenX: x, screenY: y, clientX: x, clientY: y - titleBar.height, pointerId: over.id ?? 1, button: over.button ?? 0 }));
  const key = (dot: Element, name: string, type: "keydown" | "keyup" = "keydown", init: KeyboardEventInit = {}) =>
    dot.dispatchEvent(new window.KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...init }));
  const press = (name: string) => [...f.el.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name)!;
  return { ...seen, seen, area, titleBar, dots, pointer, key, press };
}

test("a click on the field moves the dot nearest to it, and only that one, to the very spot", () => {
  const m = mount([SKY, ROSE]);
  m.pointer("pointerdown", 517, 117);
  m.pointer("pointerup", 517, 117);
  expect(m.commits).toEqual([[SKY, { h: hueOf(90), s: 1 }]]);
});

test("a drag shows every step and is kept once, at the end", () => {
  const m = mount([SKY]);
  m.pointer("pointerdown", MIDDLE.x, 67);
  m.pointer("pointermove", 417, MIDDLE.y);
  m.pointer("pointermove", 517, MIDDLE.y);
  expect(m.previews.map(([dot]) => dot!.s)).toEqual([1, 0.5, 1]);
  expect(m.commits).toEqual([]);
  m.pointer("pointerup", 517, MIDDLE.y);
  expect(m.commits).toEqual([[{ h: hueOf(90), s: 1 }]]);
  m.pointer("pointermove", 417, MIDDLE.y);
  expect(m.previews).toHaveLength(3);
});

test("a dot pressed off its middle does not jump, and a press without a move keeps the colour", () => {
  const m = mount([{ h: hueOf(90), s: 0.5 }]);
  const [dot] = m.dots();
  m.pointer("pointerdown", 425, 122, { on: dot! });
  m.pointer("pointermove", 425, 122);
  m.pointer("pointerup", 425, 122);
  expect([m.previews, m.commits]).toEqual([[], []]);
  m.pointer("pointerdown", 425, 122, { on: dot! });
  m.pointer("pointermove", 525, 122);
  m.pointer("pointerup", 525, 122);
  expect(m.commits).toEqual([[{ h: hueOf(90), s: 1 }]]);
});

test("a drag follows the pointer alone, also when the page moves or the field is hidden under it", () => {
  const m = mount([SKY]);
  const pageIs = (rect: Partial<typeof WIDE>): void => { m.area.getBoundingClientRect = () => ({ ...WIDE, ...rect }) as DOMRect; };
  m.pointer("pointerdown", 517, MIDDLE.y);
  pageIs({ top: 82, width: 402 });
  m.titleBar.height = 28;
  m.pointer("pointermove", 417, MIDDLE.y);
  pageIs({ left: 0, top: 0, width: 0, height: 0 });
  m.pointer("pointermove", 367, MIDDLE.y);
  m.pointer("pointerup", 367, MIDDLE.y);
  expect(m.previews.map(([dot]) => dot)).toEqual([1, 0.5, 0.25].map((s) => ({ h: hueOf(90), s })));
  expect(m.commits).toEqual([[{ h: hueOf(90), s: 0.25 }]]);
});

test("outside the field a dot stays on its edge", () => {
  const m = mount([SKY]);
  m.pointer("pointerdown", 517, MIDDLE.y);
  m.pointer("pointermove", 2000, 167);
  m.pointer("pointerup", 2000, 167);
  expect(m.commits).toEqual([[{ h: hueOf(135), s: 1 }]]);
  const { left, top } = m.dots()[0]!.style;
  expect([left, top]).toEqual(["calc(50% + 1.0000 * (50% - 17px))", "calc(50% + 1.0000 * (50% - 17px))"]);
});

test("a cancelled drag brings back the colour from before it", () => {
  const m = mount([SKY]);
  const before = m.dots()[0]!.style.left;
  m.pointer("pointerdown", 517, MIDDLE.y);
  expect(m.dots()[0]!.style.left).not.toBe(before);
  m.pointer("pointercancel", 517, MIDDLE.y);
  m.pointer("pointerup", 517, MIDDLE.y);
  expect(m.dots()[0]!.style.left).toBe(before);
  expect([m.commits, m.seen.cancels]).toEqual([[], 1]);
});

test("a second finger and the right button move nothing", () => {
  const m = mount([SKY]);
  m.pointer("pointerdown", 517, MIDDLE.y, { button: 2 });
  expect(m.previews).toEqual([]);
  m.pointer("pointerdown", 517, MIDDLE.y);
  m.pointer("pointerdown", 117, MIDDLE.y, { id: 2 });
  m.pointer("pointermove", 117, MIDDLE.y, { id: 2 });
  m.pointer("pointerup", 117, MIDDLE.y, { id: 2 });
  expect(m.commits).toEqual([]);
  m.pointer("pointerup", 517, MIDDLE.y);
  expect(m.commits).toEqual([[{ h: hueOf(90), s: 1 }]]);
});

test("arrow keys move the focused dot in steps of .08, a held key is kept once, and the focus stays", () => {
  const m = mount([SKY, { h: hueOf(90), s: 0.5 }]);
  const dot = m.dots()[1]!;
  dot.focus();
  m.key(dot, "ArrowRight");
  m.key(dot, "ArrowRight");
  expect(m.commits).toEqual([]);
  m.key(dot, "ArrowRight", "keyup");
  expect(m.commits).toHaveLength(1);
  expect(m.commits[0]![0]).toEqual(SKY);
  expect(m.commits[0]![1]!.s).toBeCloseTo(0.66, 10);
  expect(document.activeElement).toBe(dot);
  for (const [name, at] of [["ArrowLeft", 0.58], ["ArrowUp", 0.58], ["ArrowDown", 0.58]] as const) {
    m.key(dot, name);
    m.key(dot, name, "keyup");
    expect(m.commits.at(-1)![1]!.s).toBeCloseTo(at, 10);
  }
  const shown = m.previews.length;
  m.key(dot, "ArrowRight", "keydown", { metaKey: true });
  m.key(dot, "a");
  expect(m.previews).toHaveLength(shown);
});

test("a held key left with the dot is kept too", () => {
  const m = mount([SKY]);
  m.dots()[0]!.focus();
  m.key(m.dots()[0]!, "ArrowLeft");
  m.press("Add a colour").focus();
  expect(m.commits).toHaveLength(1);
});

test("plus adds up to three colours and minus takes the last one away; neither loses the focus", () => {
  const m = mount([SKY]);
  const [add, remove] = [m.press("Add a colour"), m.press("Remove a colour")];
  expect([remove.disabled, add.disabled]).toEqual([true, false]);
  add.focus();
  add.click();
  add.click();
  expect(m.commits.at(-1)).toEqual([SKY, { h: 315, s: 0.75 }, { h: 30, s: 0.75 }]);
  expect([m.dots().length, add.disabled]).toEqual([3, true]);
  expect(document.activeElement).toBe(remove);
  remove.click();
  remove.click();
  expect(m.commits.at(-1)).toEqual([SKY]);
  expect(document.activeElement).toBe(add);
});

test("a colour added to grey is a visible one", () => {
  const m = mount([{ h: 255, s: 0 }]);
  m.press("Add a colour").click();
  expect(m.commits).toEqual([[{ h: 255, s: 0 }, { h: 330, s: 0.6 }]]);
});

test("a screen reader can say each dot, and the focus moves on when its dot goes away", () => {
  const m = mount([{ h: 255, s: 0 }, { h: 150, s: 0.7 }, ROSE]);
  expect(m.dots().map((dot) => [dot.getAttribute("aria-label"), dot.getAttribute("aria-valuetext")])).toEqual([
    ["Colour 1, use arrow keys", "grey"],
    ["Colour 2, use arrow keys", "green, 70%"],
    ["Colour 3, use arrow keys", "pink, 75%"],
  ]);
  m.dots()[2]!.focus();
  field!.show([SKY]);
  expect(document.activeElement).toBe(m.dots()[0]!);
});
