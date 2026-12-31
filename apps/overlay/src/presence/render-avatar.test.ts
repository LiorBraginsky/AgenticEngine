import { afterEach, expect, spyOn, test } from "bun:test";
import { mountPresence, type PresenceHandle } from "./render.js";
import { ACTIVITIES, type AvatarHandle, type AvatarOptions, type MountAvatar } from "./avatar/index.js";

interface FakeAvatar {
  readonly canvas: HTMLCanvasElement;
  readonly opts: AvatarOptions;
  readonly calls: string[];
}
const made: FakeAvatar[] = [];
const fakeAvatar = (works = true): MountAvatar => (canvas, opts = {}) => {
  if (!works) return null;
  const calls: string[] = [];
  made.push({ canvas, opts, calls });
  const handle: AvatarHandle = {
    setState: (s) => { calls.push(`state:${s}`); },
    setLevel: (l) => { calls.push(`level:${l}`); },
    setMood: () => {},
    setTheme: (t) => { calls.push(`theme:${t}`); },
    setReducedMotion: (on) => { calls.push(`reduced:${on}`); },
    wake: () => { calls.push("wake"); },
    pose: () => ({ at: 0, values: [1] }),
    paint: (from) => { calls.push(`paint:${from?.values.join() ?? ""}`); },
    destroy: () => { calls.push("destroy"); },
  };
  return handle;
};

const ORB = { mode: "orb", character: "ember" } as const;
const live: PresenceHandle[] = [];
const host = (): HTMLElement => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
};
afterEach(() => {
  for (const h of live.splice(0)) h.destroy();
  made.length = 0;
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
});

test("the large presence mounts the avatar in its starting state and theme", () => {
  document.documentElement.setAttribute("data-theme", "light");
  const h = mountPresence(host(), ORB, "lg", "attention", { mountAvatar: fakeAvatar() });
  live.push(h);
  expect(made).toHaveLength(1);
  expect(made[0]!.opts.initial).toBe("attention");
  expect(made[0]!.opts.theme).toBe("light");
  expect(made[0]!.canvas.isConnected).toBe(true);
});

test("the avatar changes gently only where it is asked to", () => {
  live.push(mountPresence(host(), ORB, "lg", "idle", { mountAvatar: fakeAvatar(), gentle: true }));
  live.push(mountPresence(host(), ORB, "lg", "idle", { mountAvatar: fakeAvatar() }));
  expect(made.map(({ opts }) => opts.gentle)).toEqual([true, false]);
});

test("the still picture steps aside only after the avatar's first frame, and returns when it stops", () => {
  const h = mountPresence(host(), ORB, "lg", "idle", { mountAvatar: fakeAvatar() });
  live.push(h);
  const orb = h.el.querySelector(".presence-orb")!;
  expect(orb.classList.contains("has-gl")).toBe(false);
  made[0]!.opts.onFirstDraw?.();
  expect(orb.classList.contains("has-gl")).toBe(true);
  made[0]!.opts.onStop?.();
  expect(orb.classList.contains("has-gl")).toBe(false);
  expect(h.el.querySelector("canvas")).toBeNull();
});

test("state, level and a switched theme reach the avatar; destroy frees it", () => {
  const h = mountPresence(host(), ORB, "lg", "idle", { mountAvatar: fakeAvatar() });
  const { calls } = made[0]!;
  calls.length = 0;
  document.documentElement.setAttribute("data-theme", "light");
  h.update({ state: "speaking", label: "", elapsedMs: 0 });
  h.setLevel(0.5);
  expect(calls).toContain("theme:light");
  expect(calls).toContain("state:speaking");
  expect(calls).toContain("level:0.5");
  h.destroy();
  expect(calls).toContain("destroy");
});

test("the small presence does not use the avatar", () => {
  const h = mountPresence(host(), ORB, "sm", "idle", { mountAvatar: fakeAvatar() });
  live.push(h);
  expect(made).toHaveLength(0);
});

test("an avatar that cannot draw leaves the still picture in place, with no dead canvas", () => {
  const h = mountPresence(host(), ORB, "lg", "idle", { mountAvatar: fakeAvatar(false) });
  live.push(h);
  expect(h.el.querySelector(".presence-orb:not(.has-gl) .presence-orb-still")).not.toBeNull();
  expect(h.el.querySelector("canvas")).toBeNull();
});

test("an avatar that throws while it builds is treated as one that cannot draw", () => {
  const boom: MountAvatar = () => { throw new Error("shader"); };
  const h = mountPresence(host(), ORB, "lg", "idle", { mountAvatar: boom });
  live.push(h);
  expect(h.el.querySelector(".presence-orb:not(.has-gl) .presence-orb-still")).not.toBeNull();
  expect(h.el.querySelector("canvas")).toBeNull();
});

test("with Reduce Motion the orb is the same one, asked to stay calm", () => {
  const mm = spyOn(window, "matchMedia").mockImplementation(
    (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
  );
  try {
    live.push(mountPresence(host(), ORB, "xl", "idle", { mountAvatar: fakeAvatar() }));
    expect(made.map(({ opts }) => opts.reducedMotion)).toEqual([true]);
  } finally {
    mm.mockRestore();
  }
});

test("every state has its own still picture, for dark and for light", async () => {
  const css = await Bun.file(new URL("../ui/presence.css", import.meta.url)).text();
  const urls = [...css.matchAll(/background-image: url\("\.\/(orb-stills\/[^"]+)"\)/g)].map((m) => m[1]!);
  const wanted = ACTIVITIES.flatMap((s) => [`orb-stills/${s}-dark.webp`, `orb-stills/${s}-light.webp`]);
  expect([...new Set(urls)].sort()).toEqual(wanted.sort());
  for (const url of wanted) expect(await Bun.file(new URL(`../ui/${url}`, import.meta.url)).exists()).toBe(true);
});
