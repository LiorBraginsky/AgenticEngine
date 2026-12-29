import { test, expect } from "bun:test";
import { mountPresence } from "./render.js";

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return host;
}

test("orb mode renders an orb and exposes state as a data attribute", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" }, "lg");
  expect(host.querySelector(".presence-orb")).not.toBeNull();
  expect(h.el.dataset.state).toBe("idle");
  h.update({ state: "working", label: "Still working · 0:12", elapsedMs: 12_000 });
  expect(h.el.dataset.state).toBe("working");
  expect(host.querySelector(".presence-label")!.textContent).toBe("Still working · 0:12");
  expect(h.el.classList.contains("has-label")).toBe(true);
});

test("no character is drawn any more: only the orb or nothing (characters removed 2026-12-11)", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "bit" }, "lg");
  expect(host.querySelector("svg")).toBeNull();
  expect(host.querySelector(".presence-orb")).not.toBeNull();
  expect(h.el.dataset.character).toBeUndefined();
});

test("voice-only shows no visual, but the status label still speaks", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "voice-only", character: "ember" });
  expect(host.querySelector(".presence-visual")!.childElementCount).toBe(0);
  h.update({ state: "thinking", label: "Thinking…", elapsedMs: 1 });
  expect(host.querySelector(".presence-label")!.textContent).toBe("Thinking…");
});

test("switching modes keeps a single presence element and swaps the visual", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" }, "lg");
  h.setPref({ mode: "voice-only", character: "ember" });
  h.setPref({ mode: "orb", character: "ember" });
  expect(host.querySelectorAll(".presence").length).toBe(1);
  expect(host.querySelectorAll(".presence-orb").length).toBe(1);
});

test("label is set as text, never parsed as HTML", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" });
  h.update({ state: "thinking", label: "<b>x</b>", elapsedMs: 0 });
  expect(host.querySelector(".presence-label b")).toBeNull();
});

test("setLevel exposes a clamped --p-level and a has-level flag", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" });
  h.setLevel(0.5);
  expect(h.el.style.getPropertyValue("--p-level")).toBe("0.500");
  expect(h.el.classList.contains("has-level")).toBe(true);
  h.setLevel(3);
  expect(h.el.style.getPropertyValue("--p-level")).toBe("1.000");
  h.setLevel(0);
  expect(h.el.classList.contains("has-level")).toBe(false);
});

test("the small presence is words only, with no orb of any kind", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" });
  h.update({ state: "thinking", label: "Thinking…", elapsedMs: 0 });
  expect(host.querySelector(".presence-visual")!.childElementCount).toBe(0);
  expect(host.querySelector(".presence-label")!.textContent).toBe("Thinking…");
});

test("orb mode without WebGL keeps the still picture of the orb (no canvas left behind)", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" }, "lg");
  const orb = host.querySelector(".presence-orb")!;
  expect(orb.classList.contains("has-gl")).toBe(false);
  expect(orb.querySelector(".presence-orb-still")).not.toBeNull();
  expect(host.querySelector("canvas")).toBeNull();
  h.update({ state: "listening", label: "Listening…", elapsedMs: 0 });
  h.setLevel(0.5);
  expect(h.el.dataset.state).toBe("listening");
  h.destroy();
});

test("a presence can start in a given state (onboarding hero starts in attention, no idle flash)", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "orb", character: "ember" }, "lg", "attention");
  expect(h.el.dataset.state).toBe("attention");
  h.destroy();
  h.destroy();
  h.update({ state: "idle", label: "", elapsedMs: 0 });
  expect(h.el.dataset.state).toBe("attention");
});

test("a destroyed presence stays inert: a late setPref mounts nothing new", () => {
  const host = makeHost();
  const h = mountPresence(host, { mode: "voice-only", character: "bit" });
  h.destroy();
  h.setPref({ mode: "orb", character: "ember" });
  expect(host.querySelector(".presence-orb")).toBeNull();
  expect(h.el.dataset.mode).toBe("voice-only");
});
