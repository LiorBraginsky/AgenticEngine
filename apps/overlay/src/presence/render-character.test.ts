import { afterEach, expect, test } from "bun:test";
import { portrait } from "./portrait.js";
import { mountPresence, type PresenceHandle } from "./render.js";
import type { MountAvatar } from "./avatar/index.js";

const SPIRIT = { mode: "orb", character: "spirit" } as const;
const MAGE = { mode: "orb", character: "mage" } as const;
const ORB = { mode: "orb", character: "ember" } as const;
const live: PresenceHandle[] = [];
const calls: string[] = [];
const fake: MountAvatar = () => {
  calls.push("mount");
  const nothing = (): void => {};
  return { setState: nothing, setLevel: nothing, setMood: nothing, setTheme: nothing, setReducedMotion: nothing, wake: nothing, pose: () => ({ at: 0, values: [] }), paint: nothing, destroy: () => { calls.push("destroy"); } };
};
const still = (el: HTMLElement): string | undefined => el.querySelector<HTMLImageElement>("img.presence-character-still")?.src;

afterEach(() => {
  for (const h of live.splice(0)) h.destroy();
  calls.length = 0;
  document.body.replaceChildren();
});

test("until a character draws, its own picture of the current state is shown", () => {
  const h = mountPresence(document.body, MAGE, "lg", "idle", { mountAvatar: () => null });
  live.push(h);
  expect(still(h.el)).toContain("/mage/stills/idle.webp");
  h.update({ state: "working", label: "", elapsedMs: 0 });
  expect(still(h.el)).toContain("/mage/stills/working.webp");
});

test("a change of character replaces who is drawn, and the orb takes its own pictures back", () => {
  const h = mountPresence(document.body, SPIRIT, "lg", "idle", { mountAvatar: fake });
  live.push(h);
  h.setPref(SPIRIT);
  expect(calls).toEqual(["mount"]);
  h.setPref(MAGE);
  expect([calls.join(), still(h.el)?.includes("/mage/")]).toEqual(["mount,destroy,mount", true]);
  h.setPref(ORB);
  expect([calls.length, still(h.el)]).toStrictEqual([5, undefined]);
});

test("where a character is too small to draw, its picture stands in; the orb still draws", () => {
  const h = mountPresence(document.body, MAGE, "lg", "idle", { mountAvatar: fake, tiny: true });
  live.push(h);
  expect(calls).toEqual([]);
  h.setPref(ORB);
  expect(calls).toEqual(["mount"]);
});

test("a portrait is a picture and never draws", () => {
  const spirit = portrait("spirit");
  expect([still(spirit)?.includes("/spirit/stills/idle.webp"), spirit.querySelector("canvas")]).toEqual([true, null]);
  expect(portrait("orb").querySelector(".presence-orb-still")).not.toBeNull();
  expect(portrait("voice-only").querySelector("img, canvas, .presence")).toBeNull();
});
