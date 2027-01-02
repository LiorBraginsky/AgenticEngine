import { afterEach, expect, spyOn, test } from "bun:test";
import { el } from "../dom/dom.js";
import { tooltip } from "./tooltip.js";

const POINTS = [{ title: "Free tier", text: "People may read it." }, { title: "Billing on", text: "They do not." }];
const made: HTMLElement[] = [];
afterEach(() => { for (const line of made.splice(0)) line.remove(); });

function shown(about: string): { sign: HTMLElement; panel: HTMLElement; line: HTMLElement } {
  const line = tooltip(el("span", "", [about]), { about, points: POINTS });
  document.body.append(line);
  made.push(line);
  return { line, sign: line.querySelector<HTMLElement>("[role=button]")!, panel: line.querySelector<HTMLElement>("[role=tooltip]")! };
}

function fire(target: EventTarget, type: string, init: Record<string, unknown> = {}): Event {
  const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), init) as unknown as Event;
  target.dispatchEvent(event);
  return event;
}

const isOpen = ({ sign, panel }: ReturnType<typeof shown>): boolean => {
  expect(sign.getAttribute("aria-expanded")).toBe(String(panel.hasAttribute("data-open")));
  return panel.hasAttribute("data-open");
};

test("the sign says what it explains, and the explanation belongs to it for a screen reader", () => {
  const tip = shown("the free tier");
  expect(tip.sign.getAttribute("aria-label")).toBe("About the free tier");
  expect(tip.sign.getAttribute("aria-describedby")).toBe(tip.panel.id);
  expect(tip.panel.textContent).toBe("Free tier People may read it.Billing on They do not.");
  expect(shown("another").panel.id).not.toBe(tip.panel.id);
});

test("a press opens it and a second press, Esc or a press outside closes it", () => {
  const tip = shown("one");
  expect(isOpen(tip)).toBe(false);
  tip.sign.click();
  expect(isOpen(tip)).toBe(true);
  fire(tip.panel, "pointerdown");
  expect(isOpen(tip)).toBe(true);
  tip.sign.click();
  expect(isOpen(tip)).toBe(false);
  tip.sign.click();
  expect(fire(document.body, "keydown", { key: "Escape" }).defaultPrevented).toBe(true);
  expect(isOpen(tip)).toBe(false);
  expect(fire(document.body, "keydown", { key: "Escape" }).defaultPrevented).toBe(false);
  tip.sign.click();
  fire(document.body, "pointerdown");
  expect(isOpen(tip)).toBe(false);
});

test("only one explanation is open at a time", () => {
  const [a, b] = [shown("one"), shown("two")];
  a.sign.click();
  b.sign.click();
  expect([isOpen(a), isOpen(b)]).toEqual([false, true]);
});

test("what is written in it is text, never markup", () => {
  const line = tooltip(el("span"), { about: "x", points: [{ title: "<b>a</b>", text: "<img src=x>" }] });
  expect(line.querySelector("[role=tooltip]")!.textContent).toBe("<b>a</b> <img src=x>");
  expect(line.querySelector("img")).toBeNull();
});

test("an open explanation stays open when its row is drawn anew, and closes when its row is gone", async () => {
  const old = shown("one");
  old.sign.click();
  const fresh = shown("one");
  old.line.remove();
  await Promise.resolve();
  expect([isOpen(old), isOpen(fresh)]).toEqual([false, true]);
  fire(document.body, "pointerover");
  fresh.sign.click();
  expect(isOpen(fresh)).toBe(false);
  fresh.sign.click();
  const other = shown("two");
  fresh.line.remove();
  await Promise.resolve();
  expect([isOpen(fresh), isOpen(other)]).toEqual([false, false]);
});

test("an explanation opened by the pointer and drawn anew does not come back under the same pointer after Esc", async () => {
  const waits = spyOn(globalThis, "setTimeout").mockImplementation(((then: () => void) => { then(); }) as unknown as typeof setTimeout);
  try {
    const old = shown("one");
    fire(old.sign, "pointermove");
    expect(isOpen(old)).toBe(true);
    const fresh = shown("one");
    old.line.remove();
    await Promise.resolve();
    expect(isOpen(fresh)).toBe(true);
    fire(document.body, "keydown", { key: "Escape" });
    fire(fresh.sign, "pointermove");
    expect(isOpen(fresh)).toBe(false);
  } finally {
    waits.mockRestore();
  }
});
