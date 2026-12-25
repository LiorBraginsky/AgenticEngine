import { expect, test } from "bun:test";
import { createCompanionView } from "../companion-view.js";

const ORB = { mode: "orb", character: "ember" } as const;

function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let clicks = 0;
  let doubles = 0;
  let menus = 0;
  const bubbles: boolean[] = [];
  const pending = new Map<number, () => void>();
  let nextTimer = 1;
  const elapse = (): void => {
    const fns = [...pending.values()];
    pending.clear();
    for (const fn of fns) fn();
  };
  const v = createCompanionView(host, ORB, {
    onOrbClick: () => clicks++,
    onOrbDoubleClick: () => doubles++,
    onMenu: () => menus++,
    timers: {
      set: (fn) => { pending.set(nextTimer, fn); return nextTimer++; },
      clear: (id) => { pending.delete(id as number); },
    },
    onBubble: (shown) => bubbles.push(shown),
    presenceDeps: { mountAvatar: () => null },
  });
  const bubble = host.querySelector<HTMLElement>(".cp-bubble")!;
  const orb = host.querySelector<HTMLElement>(".cp-orb")!;
  const text = () => (bubble.hidden ? undefined : bubble.textContent);
  const press = (target: HTMLElement, from: [number, number], to: [number, number]) => {
    const w = (globalThis as unknown as { window: { MouseEvent: typeof MouseEvent } }).window;
    target.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true, button: 0, screenX: from[0], screenY: from[1] }));
    target.dispatchEvent(new w.MouseEvent("click", { bubbles: true, screenX: to[0], screenY: to[1] }));
  };
  return { host, v, bubble, orb, text, press, elapse, clicks: () => clicks, doubles: () => doubles, menus: () => menus, bubbles };
}

test("a large orb and a bubble, and nothing else: no wave, no dots, no buttons", () => {
  const { host, v } = mount();
  expect(host.querySelector("#companion > .cp-orb .presence.presence-xl .presence-orb")).not.toBeNull();
  expect(v.el.children).toHaveLength(2);
  expect(host.querySelector("button")).toBeNull();
});

test("the bubble follows who is talking and tells the window when it comes and goes", () => {
  const t = mount();
  t.v.setState("listening");
  expect(t.text()).toBeUndefined();
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "what's on" });
  expect(t.text()).toBe("what's on");
  expect(t.bubble.getAttribute("aria-busy")).toBe("true");
  t.v.caption({ type: "user", text: "What's on my plate?" });
  t.v.setState("thinking");
  expect(t.text()).toBe("What's on my plate?");
  expect(t.bubble.hasAttribute("aria-busy")).toBe(false);
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "Two things." });
  expect(t.text()).toBe("Two things.");
  expect(t.bubble.dataset["kind"]).toBe("engine");
  t.v.setState("listening");
  expect(t.text()).toBeUndefined();
  expect(t.bubbles).toEqual([true, false]);
  expect(t.v.bubble).toBe(false);
});

test("words from speech and from the model are text, never markup", () => {
  const t = mount();
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "<img src=x onerror=alert(1)>" });
  expect(t.text()).toBe("<img src=x onerror=alert(1)>");
  expect(t.bubble.querySelector("img")).toBeNull();
});

test("tucked behind the edge: marked with its side, and no bubble even if words arrive", () => {
  const t = mount();
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "Two things." });
  t.v.setTucked("right");
  expect(t.v.el.dataset["tucked"]).toBe("right");
  expect(t.text()).toBeUndefined();
  t.v.caption({ type: "engine", text: "And one more." });
  expect(t.text()).toBeUndefined();
  t.v.setTucked(null);
  expect(t.v.el.dataset["tucked"]).toBeUndefined();
  expect(t.text()).toBe("And one more.");
});

test("a press on the orb that stays put is a click; one that moved (a drag) is not; the bubble is not the orb", () => {
  const t = mount();
  t.press(t.orb, [100, 100], [101, 101]);
  t.elapse();
  expect(t.clicks()).toBe(1);
  t.press(t.orb, [100, 100], [140, 100]);
  t.elapse();
  expect(t.clicks()).toBe(1);
  t.v.setState("muted");
  t.press(t.bubble, [100, 100], [100, 100]);
  t.elapse();
  expect(t.clicks()).toBe(1);
});

test("one click counts only once no second one followed; two quick clicks are a double click, not two clicks", () => {
  const t = mount();
  t.press(t.orb, [100, 100], [100, 100]);
  expect(t.clicks()).toBe(0);
  t.elapse();
  expect([t.clicks(), t.doubles()]).toEqual([1, 0]);
  t.press(t.orb, [100, 100], [100, 100]);
  t.press(t.orb, [100, 100], [100, 100]);
  t.elapse();
  expect([t.clicks(), t.doubles()]).toEqual([1, 1]);
});

test("a right click asks for the menu and never shows the WebView's own", () => {
  const t = mount();
  const w = (globalThis as unknown as { window: { MouseEvent: typeof MouseEvent } }).window;
  const e = new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  t.orb.dispatchEvent(e);
  expect(t.menus()).toBe(1);
  expect(e.defaultPrevented).toBe(true);
});

test("the bubble's text can be turned off: words are hidden, a state line still shows", () => {
  const t = mount();
  t.v.setWords(false);
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "Two things." });
  expect(t.text()).toBeUndefined();
  t.v.setState("muted");
  expect(t.text()).toBe("Muted");
  t.v.setWords(true);
  t.v.setState("speaking");
  expect(t.text()).toBe("Two things.");
});

test("the bubble marks the user's draft words, and shows what Engine says as plain text", () => {
  const t = mount();
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "what's on my plate", draft: "plate".length });
  expect([...t.bubble.querySelectorAll(".lw-draft")].map((n) => n.textContent)).toEqual(["plate"]);
  t.v.caption({ type: "user", text: "What's on my plate?" });
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "Two things." });
  expect(t.text()).toBe("Two things.");
  expect(t.bubble.querySelector(".lw")).toBeNull();
});
