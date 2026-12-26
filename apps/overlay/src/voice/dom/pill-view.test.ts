import { expect, test } from "bun:test";
import { createPillView, FLAT_WAVE, pushWave, WAVE_BARS, WAVE_STEP_MS } from "../pill-view.js";

const ORB = { mode: "orb", character: "ember" } as const;

function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let stops = 0;
  const v = createPillView(host, ORB, () => stops++);
  const lines = () =>
    [...host.querySelectorAll<HTMLElement>(".vp-line")].map((n) => `${n.dataset["age"]}:${n.textContent}`);
  const status = () => {
    const s = host.querySelector<HTMLElement>(".vp-status")!;
    return s.hidden ? undefined : s.textContent;
  };
  return { host, v, lines, status, stops: () => stops };
}

test("variant B layout: orb, wave, thinking dots, end button on top; captions below", () => {
  const { host, v, stops } = mount();
  expect(host.querySelector(".vp-top .vp-presence .presence-orb")).not.toBeNull();
  expect(host.querySelectorAll(".vp-wave > span")).toHaveLength(WAVE_BARS);
  expect(host.querySelectorAll(".vp-dots > span")).toHaveLength(3);
  expect(host.querySelector(".vp-top + .vp-text")).not.toBeNull();
  host.querySelector<HTMLButtonElement>(".vp-stop")!.click();
  expect(stops()).toBe(1);
  v.setState("thinking");
  expect(v.el.dataset["state"]).toBe("thinking");
});

test("with nothing said yet the bottom line shows the state; then the words replace it", () => {
  const t = mount();
  t.v.setState("listening");
  expect(t.status()).toBe("Listening…");
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "what's on" });
  expect(t.status()).toBeUndefined();
  expect(t.lines()).toEqual(["0:what's on"]);
});

test("the newest line is age 0, older lines age up (faded by CSS); a growing partial keeps its node", () => {
  const t = mount();
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "what's" });
  const node = t.host.querySelector(".vp-line");
  t.v.caption({ type: "partial", text: "what's on my plate" });
  expect(t.host.querySelector(".vp-line")).toBe(node);
  t.v.caption({ type: "user", text: "What's on my plate?" });
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "Two things." });
  expect(t.lines()).toEqual(["1:What's on my plate?", "0:Two things."]);
});

test("live partials are hidden from screen readers; finished lines are read", () => {
  const t = mount();
  t.v.caption({ type: "partial", text: "uh" });
  expect(t.host.querySelector(".vp-line")!.getAttribute("aria-hidden")).toBe("true");
  t.v.caption({ type: "user", text: "Hello" });
  expect(t.host.querySelector(".vp-line")!.hasAttribute("aria-hidden")).toBe(false);
});

test("errors and mute show as the newest line, over the captions", () => {
  const t = mount();
  t.v.caption({ type: "user", text: "Hello" });
  t.v.setState("error", "voice_disabled");
  expect(t.status()).toBe("Voice is off: turn it on in Settings");
  expect(t.lines()).toEqual(["1:Hello"]);
});

test("daemon text is set as text, never parsed as HTML", () => {
  const t = mount();
  t.v.setState("speaking");
  t.v.caption({ type: "engine", text: "<img src=x onerror=alert(1)>" });
  expect(t.host.querySelector("img")).toBeNull();
  expect(t.lines()).toEqual(["0:<img src=x onerror=alert(1)>"]);
});

test("the state line's detail is set as text, never parsed as HTML", () => {
  const markup = "<img src=x onerror=alert(1)>";
  const t = mount();
  t.v.setState("error", markup);
  expect(t.status()).toBe(markup);
  t.v.setState("loading", markup);
  expect(t.status()).toBe("Getting my voice ready…");
  expect(t.host.querySelector("img")).toBeNull();
});

test("the wave shifts in a bar per step from the live level, and goes flat when not listening or speaking", () => {
  const t = mount();
  t.v.setState("speaking");
  const bars = () => [...t.host.querySelectorAll<HTMLElement>(".vp-wave > span")].map((b) => b.style.height);
  t.v.setLevel(1, 1000);
  expect(bars().at(-1)).toBe("16px");
  t.v.setLevel(0, 1000 + WAVE_STEP_MS / 2);
  expect(bars().at(-1)).toBe("16px");
  t.v.setLevel(0, 1000 + WAVE_STEP_MS);
  expect(bars().slice(-2)).toEqual(["16px", "3px"]);
  t.v.setState("thinking");
  expect(new Set(bars())).toEqual(new Set(["3px"]));
});

test("pushWave keeps the bar count and clamps the level", () => {
  expect(pushWave(FLAT_WAVE, 2)).toHaveLength(WAVE_BARS);
  expect(pushWave(FLAT_WAVE, 2).at(-1)).toBe(16);
  expect(pushWave(FLAT_WAVE, -1).at(-1)).toBe(3);
});

test("voice only: no avatar and no mic glyph stand in; the sound wave leads the pill", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  createPillView(host, { mode: "voice-only", character: "ember" }, () => {});
  expect(host.querySelector(".vp-presence .presence-visual")!.childElementCount).toBe(0);
  expect(host.querySelector(".vp-mic")).toBeNull();
  const top = [...host.querySelector(".vp-top")!.children].map((n) => n.className);
  expect(top).toEqual(["vp-presence", "vp-wave", "vp-dots", "vp-spacer", "vp-stop"]);
});

test("the words that may still change are marked as a draft; the final phrase has none", () => {
  const t = mount();
  t.v.setState("hearing");
  t.v.caption({ type: "partial", text: "what's on my plate", draft: "my plate".length });
  const draft = () => [...t.host.querySelectorAll(".lw-draft")].map((n) => n.textContent!.trim());
  expect(draft()).toEqual(["my", "plate"]);
  t.v.caption({ type: "user", text: "What's on my plate?" });
  expect(draft()).toEqual([]);
  expect(t.lines()).toEqual(["0:What's on my plate?"]);
});
