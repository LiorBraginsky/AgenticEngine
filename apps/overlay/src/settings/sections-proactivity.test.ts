import { afterEach, expect, test } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { createSettingsController } from "./controller.js";
import { listeningSection, proactivityPage } from "./sections-voice.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import type { ProactiveStatus } from "../proactive/api.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks, ProactiveSettingsCallbacks } from "./ui-types.js";

let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });
async function until(cond: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>((r) => setTimeout(r, 1));
  }
}

const status = (over: Partial<ProactiveStatus> = {}): ProactiveStatus => ({
  level: "armed",
  mutedUntil: null,
  silenced: [],
  checks: [
    { id: "locked", state: "clear", label: "Mac is unlocked" },
    { id: "focus", state: "unknown", label: "Focus / Do Not Disturb is off" },
  ],
  ...over,
});

function mount(s: ProactiveStatus | null, proactive = true, saveOk = true, change: (d: EngineSettings) => void = () => undefined) {
  const view = sampleView();
  change(view.settings);
  const draft = view.settings;
  const edits: EngineSettings[] = [];
  const calls: string[] = [];
  const api: ProactiveSettingsCallbacks = {
    status: async () => s,
    unmute: async () => { calls.push("unmute"); return saveOk; },
    restore: async (k) => { calls.push(`restore:${k}`); return true; },
    reload: () => { calls.push("reload"); },
  };
  const cb: Callbacks = {
    edit: (m) => { const d = structuredClone(draft); m(d); edits.push(d); },
    undo: () => undefined, discard: () => undefined, copy: () => undefined,
    ...(proactive ? { proactive: api } : {}),
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  host.append(...proactivityPage(view, draft, cb));
  return { edits, calls };
}

test("'This place is private' saves privatePlace", () => {
  const m = mount(status());
  const sel = host!.querySelector<HTMLInputElement>("input[role=switch][name=private-place]")!;
  expect(sel.checked).toBe(false);
  sel.checked = true;
  sel.dispatchEvent(new window.Event("change", { bubbles: true }));
  expect(m.edits.at(-1)?.proactivity.privatePlace).toBe(true);
});

test("readiness lists every check with its state; unknown says it can't be checked yet", async () => {
  mount(status());
  await until(() => host!.querySelector("[data-check]") !== null, "the checks");
  expect(host!.querySelector("[data-check=locked]")?.getAttribute("data-state")).toBe("clear");
  expect(host!.querySelector("[data-check=focus]")?.textContent).toContain("Can't check on this Mac yet");
});

test("Unmute and Restore go to the daemon, then the form reloads", async () => {
  const m = mount(status({ mutedUntil: "2026-12-11T00:00:00.000Z", silenced: [{ key: "ritual:r1", label: "Evening close", why: "ignored" }] }));
  await until(() => host!.querySelector("[data-action=unmute]") !== null, "Unmute");
  host!.querySelector<HTMLButtonElement>("[data-action=unmute]")!.click();
  await until(() => m.calls.length === 2, "unmute + reload");
  host!.querySelector<HTMLButtonElement>("[data-silenced='ritual:r1'] [data-action=restore]")!.click();
  await until(() => m.calls.length === 4, "restore + reload");
  expect(m.calls).toEqual(["unmute", "reload", "restore:ritual:r1", "reload"]);
  expect(host!.querySelector("[data-silenced='ritual:r1']")?.textContent).toContain("ignored twice");
});

test("no daemon: says so; no proactive api: no status block at all", async () => {
  mount(null);
  await until(() => !host!.querySelector("[data-proactive-status]")?.textContent?.startsWith("Checking"), "the status reply");
  expect(host!.querySelector("[data-proactive-status]")?.textContent).toBe("Can't reach Engine to check.");
  host?.remove();
  mount(status(), false);
  expect(host!.querySelector("[data-proactive-status]")).toBeNull();
});

test("one line says why Engine stays quiet, and See why opens the checks behind it", async () => {
  const blocked = { id: "quiet_hours", state: "blocked", label: "Outside quiet hours" } as const;
  mount(status({ checks: [...status().checks, blocked] }));
  const row = host!.querySelector<HTMLElement>("[data-proactive-status]")!;
  await until(() => row.querySelector("[data-check]") !== null, "the checks");
  const line = [...row.querySelectorAll(".field-text > *")].map((n) => n.textContent);
  expect(line).toEqual(["Right now Engine stays quiet", "It is within quiet hours."]);
  const why = [...row.querySelectorAll("button")].find((b) => b.textContent === "See why")!;
  const checks = document.getElementById(why.getAttribute("aria-controls")!)!;
  expect([checks.hidden, why.getAttribute("aria-expanded")]).toEqual([true, "false"]);
  why.click();
  expect([checks.hidden, why.getAttribute("aria-expanded")]).toEqual([false, "true"]);
  expect([...checks.children].map((li) => li.getAttribute("data-check"))).toEqual(["locked", "focus", "quiet_hours"]);
});

test("the line names what it is: a check that can't be done, asking each time, or nothing in the way", async () => {
  const said = async (s: ProactiveStatus): Promise<(string | null)[]> => {
    host?.remove();
    mount(s);
    await until(() => host!.querySelector("[data-check]") !== null, "the checks");
    return [...host!.querySelectorAll("[data-proactive-status] .field-text > *")].map((n) => n.textContent);
  };
  expect(await said(status())).toEqual(["Right now Engine stays quiet", "Can't check on this Mac yet: Focus / Do Not Disturb is off."]);
  expect(await said(status({ checks: [{ id: "private_audio", state: "unknown", label: "Headphones on, or this place is marked private" }] }))).toEqual(["Right now Engine stays quiet", "Can't tell if headphones are on."]);
  expect(await said(status({ level: "once", checks: [{ id: "level", state: "blocked", label: "Speak first is allowed" }] }))).toEqual(["Right now Engine stays quiet", "It is set to ask each time."]);
  expect(await said(status({ checks: [{ id: "locked", state: "clear", label: "Mac is unlocked" }] }))).toEqual(["Right now Engine can speak first", "Every check is OK."]);
});

test("a failed Unmute says so instead of looking done", async () => {
  const m = mount(status({ mutedUntil: "2026-12-11T00:00:00.000Z" }), true, false);
  await until(() => host!.querySelector("[data-action=unmute]") !== null, "Unmute");
  host!.querySelector<HTMLButtonElement>("[data-action=unmute]")!.click();
  await until(() => host!.querySelector("[data-proactive-error]") !== null, "the error note");
  const unmuteCalls = (): number => m.calls.filter((c) => c === "unmute").length;
  host!.querySelector<HTMLButtonElement>("[data-action=unmute]")!.click();
  await until(() => unmuteCalls() === 2, "the second unmute");
  await until(() => host!.querySelectorAll("[data-proactive-error]").length === 1, "one note");
});

test("the section has no row about remembering: Memory has the switches", () => {
  mount(null, false);
  const labels = [...new Set([...host!.querySelectorAll<HTMLInputElement>("select, .dd-trigger, input:not([type=time])")].map((s) => s.name))];
  expect(labels).toStrictEqual(["speakFirst", "private-place"]);
});

test("while a check can't be done, a sentence says that Engine can't speak first at all, whatever else is in the way", async () => {
  const sentence = async (checks: ProactiveStatus["checks"]): Promise<string | null> => {
    host?.remove();
    mount(status({ checks }));
    await until(() => host!.querySelector("[data-check]") !== null, "the checks");
    const p = host!.querySelector<HTMLElement>("[data-cannot-speak]")!;
    return p.hidden ? null : p.textContent;
  };
  const mic = { id: "mic_in_use", state: "unknown", label: "Microphone is not in use" } as const;
  const quiet = { id: "quiet_hours", state: "blocked", label: "Outside quiet hours" } as const;
  expect(await sentence([mic])).toStartWith("Engine can't speak first on this Mac yet");
  expect(await sentence([quiet, mic])).toStartWith("Engine can't speak first on this Mac yet");
  expect(await sentence([{ ...mic, state: "clear" }, quiet])).toBeNull();
  expect(await sentence([{ id: "private_audio", state: "unknown", label: "Headphones on" }])).toBeNull();
});

test("the microphone goes off after two minutes until the person picks another time, which is saved and can be undone", async () => {
  const engine = revisioned();
  host = document.createElement("div");
  document.body.appendChild(host);
  const c = createSettingsController({ api: { fetchFn: engine.fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, root: host });
  await c.load();
  const list = (): ReturnType<typeof listOn> => listOn(host!.querySelector('.st-page[data-tab="voice"]')!, "microphone-silence");
  const shown = (): string | null | undefined => list().trigger.querySelector(".dd-value")?.textContent;
  expect([shown(), ...list().labels()]).toStrictEqual(["2 minutes", "1 minute", "2 minutes", "5 minutes", "10 minutes", "Never"]);
  for (const [label, minutes] of [["Never", "never"], ["5 minutes", 5]] as const) {
    list().pick(label);
    await c.flush();
    expect([engine.get().voice.silenceMinutes, shown()]).toStrictEqual([minutes, label]);
  }
  expect(c.undo()).toBe(true);
  await c.flush();
  expect([engine.get().voice.silenceMinutes, shown()]).toStrictEqual(["never", "Never"]);
});

test("the row on Voice says when Engine speaks first and its quiet hours, and opens the page with them", () => {
  const { settings } = sampleView();
  settings.proactivity = { ...settings.proactivity, speakFirst: "once", quietHours: { start: "22:00", end: "07:30" } };
  const opened: string[] = [];
  const card = listeningSection(settings, { edit: () => undefined, undo: () => undefined, discard: () => undefined, copy: () => undefined, open: (page) => { opened.push(page); } });
  const row = card.querySelector<HTMLButtonElement>('[name="open speaks-first"]')!;
  expect([".ds-press-title", ".ds-press-sub"].map((x) => row.querySelector(x)?.textContent)).toEqual(["When Engine speaks first", "Ask each time. Quiet 22:00–07:30"]);
  row.click();
  expect(opened).toEqual(["speaks-first"]);
});
