/**
 * Where rituals started, as label rows: read from the rituals view's `started` runs, shown in the
 * palette chat and in Memory History at the point in time, only for runs inside the loaded
 * messages. No ids are shown. happy-dom via test-setup/dom-preload.
 */
import { afterEach, expect, test } from "bun:test";
import type { RitualsView } from "./api.js";
import { ritualMarkers, startedLabel } from "./feed-markers.js";
import { createPalette } from "../palette/palette.js";
import { createConversationFeed } from "../conversation/feed.js";
import { formatWhen } from "../conversation/feed-view.js";
import { fakeConversation, history } from "../conversation/fake-daemon.test-util.js";
import { createMemoryController } from "../memory/controller.js";

const NOW = Date.UTC(2026, 11, 18, 12, 30);
const RUN_ID = "6f1c2d3e-aaaa-bbbb-cccc-000000000001";
const view = (started: RitualsView["started"]): RitualsView => ({ rituals: [], due: [], commitments: [], active: null, ...(started ? { started } : {}) });
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const made: HTMLElement[] = [];
afterEach(() => { for (const e of made.splice(0)) e.remove(); });
function host(): HTMLElement {
  const d = document.createElement("div");
  document.body.appendChild(d);
  made.push(d);
  return d;
}

test("the markers are the started runs: name · started; a failed read keeps the last list; changes are reported", async () => {
  let answer: () => Promise<RitualsView> = () => Promise.resolve(view([{ id: RUN_ID, ritualName: "Morning check-in", startedAt: 5 }]));
  const m = ritualMarkers(() => answer());
  expect(m.list()).toEqual([]);
  expect(await m.refresh()).toBe(true);
  expect(m.list()).toEqual([{ key: `ritual-${RUN_ID}`, at: 5, text: "Morning check-in · started" }]);
  expect(await m.refresh()).toBe(false); // the same list: no redraw
  answer = () => Promise.reject(new Error("down"));
  expect(await m.refresh()).toBe(false);
  expect(m.list()).toHaveLength(1);
  answer = () => Promise.resolve(view(undefined)); // an older daemon: no labels
  expect(await m.refresh()).toBe(true);
  expect(m.list()).toEqual([]);
  expect(startedLabel("Close the day")).toBe("Close the day · started");
});

// Ten messages a minute apart ending at NOW; one run started inside them, one long before.
const STARTED_AT = NOW - 90_000;
const runs = (): Promise<RitualsView> =>
  Promise.resolve(view([
    { id: RUN_ID, ritualName: "Morning check-in", startedAt: STARTED_AT },
    { id: "older", ritualName: "Close the day", startedAt: NOW - 86_400_000 * 3 },
  ]));
/** The palette draws with the real clock, Memory here with NOW. */
const label = (now = Date.now()): string => `Morning check-in · started ${formatWhen(STARTED_AT, now)}`;
const order = (root: HTMLElement): string[] =>
  [...root.querySelectorAll(".feed-marker, .turn")].map((e) => (e.classList.contains("feed-marker") ? `[${e.textContent}]` : (e.textContent ?? "")));

test("palette: the label sits before the first message after the start; a run outside the loaded span has none", async () => {
  const conv = fakeConversation(history(10, NOW), 6);
  const p = createPalette(host(), {
    onAsk: () => {}, onCommand: () => {}, onCopy: () => {}, busy: () => false,
    feed: createConversationFeed({ loadPage: conv.loadPage }),
    markers: ritualMarkers(runs),
  });
  await settle();
  p.handleKey({ key: "Enter" }); // nothing typed: the conversation row opens the chat
  await settle();
  const chat = p.root.querySelector<HTMLElement>(".pl-chat")!;
  expect(order(chat)).toEqual(["message 4", "message 5", "message 6", "message 7", `[${label()}]`, "message 8", "message 9"]);
  expect(chat.textContent).not.toContain("Close the day");
  expect(chat.textContent).not.toContain(RUN_ID.slice(0, 8));
});

test("palette: a turn after the Start adds below the label; the earlier words stay", async () => {
  const conv = fakeConversation(history(4, STARTED_AT - 1), 30);
  const feed = createConversationFeed({ loadPage: conv.loadPage, now: () => NOW });
  const p = createPalette(host(), { onAsk: () => {}, onCommand: () => {}, onCopy: () => {}, busy: () => false, feed, markers: ritualMarkers(runs) });
  await settle();
  // The ritual's opening goes out as a normal turn: nothing is cleared.
  p.requestStarted("▶ Morning check-in");
  p.answer("Good morning.");
  await settle();
  const chat = p.root.querySelector<HTMLElement>(".pl-chat")!;
  // The whole conversation is loaded: the older run, before every message, labels the top.
  expect(order(chat)).toEqual([
    `[Close the day · started ${formatWhen(NOW - 86_400_000 * 3, Date.now())}]`,
    "message 0", "message 1", "message 2", "message 3",
    `[${label()}]`,
    "▶ Morning check-in", "Good morning.",
  ]);
});

test("palette: after a Start the label shows while the opening turn is in flight", async () => {
  const startedAt = Date.now() - 1000;
  const conv = fakeConversation(history(3, startedAt - 60_000), 30);
  let started: RitualsView["started"] = [];
  const p = createPalette(host(), {
    onAsk: () => {}, onCommand: () => {}, onCopy: () => {}, busy: () => false,
    feed: createConversationFeed({ loadPage: conv.loadPage }),
    markers: ritualMarkers(() => Promise.resolve(view(started))),
  });
  await settle();
  // The daemon started the run; the opening goes out. No answer has come yet.
  started = [{ id: RUN_ID, ritualName: "Morning check-in", startedAt }];
  p.requestStarted("▶ Morning check-in");
  await settle();
  const chat = p.root.querySelector<HTMLElement>(".pl-chat")!;
  expect(p.root.querySelector(".pl-thinking")).not.toBeNull();
  expect(order(chat).slice(-2)).toEqual([`[Morning check-in · started ${formatWhen(startedAt, Date.now())}]`, "▶ Morning check-in"]);
});

test("Memory History shows the same label at the same place", async () => {
  const conv = fakeConversation(history(10, NOW), 30);
  const els = { title: host(), back: host(), home: host(), history: host(), facts: host() };
  const c = createMemoryController({
    api: { fetchFn: () => Promise.resolve(Response.json({ facts: [] })), baseUrl: "http://127.0.0.1:7777", token: "t" },
    els,
    feed: createConversationFeed({ loadPage: conv.loadPage }),
    markers: ritualMarkers(runs),
    now: () => NOW,
    keys: { addEventListener: () => {} },
  });
  c.start();
  c.open("history");
  await settle();
  const rows = order(els.history);
  expect(rows.indexOf(`[${label(NOW)}]`)).toBe(rows.indexOf("message 8") - 1);
  // The whole conversation is loaded, but the older run predates every message: before the first.
  expect(rows[0]).toBe(`[Close the day · started ${formatWhen(NOW - 86_400_000 * 3, NOW)}]`);
  expect(rows.filter((r) => r.startsWith("["))).toHaveLength(2);
});
