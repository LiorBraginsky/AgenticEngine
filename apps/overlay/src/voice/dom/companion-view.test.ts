/** DOM tests for the companion (happy-dom via bunfig preload), beside the pill's for the same reason. */
import { expect, test } from "bun:test";
import { createCompanionView } from "../companion-view.js";

const ORB = { mode: "orb", character: "ember" } as const;

function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let clicks = 0;
  const bubbles: boolean[] = [];
  const v = createCompanionView(host, ORB, {
    onOrbClick: () => clicks++,
    onBubble: (shown) => bubbles.push(shown),
    presenceDeps: { mountAvatar: () => null },
  });
  const bubble = host.querySelector<HTMLElement>(".cp-bubble")!;
  const orb = host.querySelector<HTMLElement>(".cp-orb")!;
  const text = () => (bubble.hidden ? undefined : bubble.textContent);
  // The test DOM has no PointerEvent: a MouseEvent carries what the code reads.
  const press = (target: HTMLElement, from: [number, number], to: [number, number]) => {
    const w = (globalThis as unknown as { window: { MouseEvent: typeof MouseEvent } }).window;
    target.dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true, button: 0, screenX: from[0], screenY: from[1] }));
    target.dispatchEvent(new w.MouseEvent("click", { bubbles: true, screenX: to[0], screenY: to[1] }));
  };
  return { host, v, bubble, orb, text, press, clicks: () => clicks, bubbles };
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
  expect(t.clicks()).toBe(1);
  t.press(t.orb, [100, 100], [140, 100]);
  expect(t.clicks()).toBe(1);
  t.v.setState("muted");
  t.press(t.bubble, [100, 100], [100, 100]);
  expect(t.clicks()).toBe(1);
});
