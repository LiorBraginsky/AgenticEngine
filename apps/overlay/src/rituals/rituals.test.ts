import { test, expect, afterEach } from "bun:test";
import { createRitualsApi, describeDue, describeSchedule, type RitualsApi, type RitualsView } from "./api.js";
import { createRitualsPanel, EMPTY_HINT } from "./panel.js";
import { createPalette } from "../palette/palette.js";

const NOW = new Date(2026, 11, 10, 21, 40).getTime();

const VIEW: RitualsView = {
  rituals: [{ id: "r1", name: "Close the day", purpose: "", times: ["21:30"], days: [1, 2, 3, 4, 5], enabled: true }],
  due: [{ id: "run1", ritualId: "r1", scheduledFor: new Date(2026, 11, 10, 21, 30).getTime(), ritualName: "Close the day" }],
  commitments: [
    { id: "c1", text: "write to Dana", dueAt: null, status: "open", prepStatus: "ready", prepResult: "Hi Dana, <b>Friday</b>", prepSeen: false },
    { id: "c2", text: "buy milk", dueAt: new Date(2026, 11, 11, 18, 0).getTime(), status: "open", prepStatus: "none", prepResult: null, prepSeen: false },
    { id: "c3", text: "old thing", dueAt: null, status: "done", prepStatus: "none", prepResult: null, prepSeen: false },
  ],
  active: null,
};

function fakeApi(view: RitualsView = VIEW): { api: RitualsApi; calls: string[] } {
  const calls: string[] = [];
  const api: RitualsApi = {
    view: () => Promise.resolve(view),
    start: (r, t) => { calls.push(`start ${r} ${t}`); return Promise.resolve("▶ x"); },
    skip: (r) => { calls.push(`skip ${r}`); return Promise.resolve(true); },
    setRitualEnabled: (id, on) => { calls.push(`enabled ${id} ${on}`); return Promise.resolve(true); },
    deleteRitual: (id) => { calls.push(`delete-ritual ${id}`); return Promise.resolve(true); },
    setCommitment: (id, p) => { calls.push(`set ${id} ${JSON.stringify(p)}`); return Promise.resolve(true); },
    deleteCommitment: (id) => { calls.push(`delete ${id}`); return Promise.resolve(true); },
  };
  return { api, calls };
}

let host: HTMLElement | undefined;
afterEach(() => { host?.remove(); host = undefined; });

const buttons = (root: HTMLElement, label: string): HTMLButtonElement[] =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === label);

test("schedule and due texts", () => {
  expect(describeSchedule({ times: ["21:30"], days: [] })).toBe("Every day · 21:30");
  expect(describeSchedule({ times: ["08:00", "21:30"], days: [1, 5] })).toBe("Mon, Fri · 08:00, 21:30");
  expect(describeDue(new Date(2026, 11, 11, 18, 0).getTime(), NOW)).toBe("tomorrow 18:00");
  expect(describeDue(new Date(2026, 11, 10, 9, 5).getTime(), NOW)).toBe("today 09:05");
});

test("panel: due ritual with Start/Skip, draft as text (never HTML), open and closed commitments, rituals", async () => {
  const { api, calls } = fakeApi();
  const started: string[] = [];
  const copied: string[] = [];
  const panel = createRitualsPanel({ api, startRitual: (id) => started.push(id), copy: (t) => copied.push(t), now: () => NOW });
  await panel.refresh();
  const root = panel.element;
  const titles = [...root.querySelectorAll(".ds-group-title")].map((e) => e.textContent);
  expect(titles).toEqual(["Due now", "Drafts ready", "Open", "Closed today", "Rituals"]);
  expect(root.querySelector(".rt-draft")?.textContent).toBe("Hi Dana, <b>Friday</b>");
  expect(root.querySelector(".rt-draft b")).toBeNull();
  buttons(root, "Start")[0]!.click();
  expect(started).toEqual(["run1"]);
  buttons(root, "Copy")[0]!.click();
  expect(copied).toEqual(["Hi Dana, <b>Friday</b>"]);
  buttons(root, "Drop")[0]!.click();
  buttons(root, "Skip")[0]!.click();
  expect(calls).toContain('set c1 {"seen":true}');
  expect(calls).toContain('set c2 {"status":"dropped"}');
  expect(calls).toContain("skip run1");
  // Every commitment row (open, draft, closed) can be deleted for good.
  expect(buttons(root, "Delete").length).toBe(4); // 3 commitments + 1 ritual
  buttons(root, "Delete")[0]!.click();
  expect(calls).toContain("delete c1");
});

test("panel: ritual names and commitment texts are shown as text, never parsed as HTML", async () => {
  const hostile = (what: string): string => `${what} <img src=x onerror=alert(1)>`;
  const { api } = fakeApi({
    active: { ...VIEW.due[0]!, ritualName: hostile("active") },
    due: [{ ...VIEW.due[0]!, ritualName: hostile("due") }],
    rituals: [{ ...VIEW.rituals[0]!, name: hostile("ritual") }],
    commitments: VIEW.commitments.map((c) => ({ ...c, text: hostile(c.id) })),
  });
  const panel = createRitualsPanel({ api, startRitual: () => {}, copy: () => {}, now: () => NOW });
  await panel.refresh();
  expect(panel.element.querySelector("img")).toBeNull();
  const labels = [...panel.element.querySelectorAll(".ds-row-label")].map((l) => l.textContent);
  expect(labels).toEqual(["active", "due", "c1", "c2", "c3", "ritual"].map(hostile));
});

test("panel: empty state hint, and an unreachable Engine shows a status line", async () => {
  const empty = createRitualsPanel({ api: fakeApi({ rituals: [], due: [], commitments: [], active: null }).api, startRitual: () => {}, copy: () => {} });
  await empty.refresh();
  expect(empty.element.textContent).toBe(EMPTY_HINT);
  const broken = fakeApi().api;
  broken.view = () => Promise.reject(new Error("down"));
  const p = createRitualsPanel({ api: broken, startRitual: () => {}, copy: () => {} });
  await p.refresh();
  expect(p.element.textContent).toContain("isn't reachable");
});

test("palette: the Rituals command opens the view, refreshes it, Esc goes back", async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  let refreshed = 0;
  const element = document.createElement("div");
  const p = createPalette(host, {
    onAsk: () => {}, onCommand: () => {}, onCopy: () => {}, busy: () => false,
    rituals: { element, refresh: () => { refreshed++; } },
  });
  p.input.value = "ritual";
  p.input.dispatchEvent(new window.Event("input") as unknown as Event);
  p.handleKey({ key: "ArrowDown" });
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("rituals");
  expect(element.hidden).toBe(false);
  expect(refreshed).toBe(1);
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
  expect(element.hidden).toBe(true);
});

test("api: replies are schema-parsed, token in the header, start returns the opening", async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const api = createRitualsApi({
    baseUrl: "http://127.0.0.1:7777",
    token: () => "tok",
    fetchFn: (url, init) => {
      seen.push({ url, ...(init ? { init } : {}) });
      if (url.endsWith("/start")) return Promise.resolve(Response.json({ ok: true, opening: "▶ Close" }));
      if (url.endsWith("/rituals")) return Promise.resolve(Response.json({ ...VIEW, extra: 1 }));
      return Promise.resolve(Response.json({ bogus: true }, { status: 404 }));
    },
  });
  expect((await api.view()).due[0]!.ritualName).toBe("Close the day");
  expect(await api.start("run 1")).toBe("▶ Close");
  expect(seen[1]!.url).toBe("http://127.0.0.1:7777/rituals/runs/run%201/start");
  // No thread id: the daemon binds the run to the one conversation.
  expect(seen[1]!.init?.body).toBe("{}");
  expect((seen[1]!.init?.headers as Record<string, string>).authorization).toBe("Bearer tok");
  expect(seen.every((s) => !s.url.includes("tok"))).toBe(true);
  expect(await api.skip("x")).toBe(false);
  const bad = createRitualsApi({ baseUrl: "", token: () => "", fetchFn: () => Promise.resolve(Response.json({ rituals: "no" })) });
  let threw = false;
  try { await bad.view(); } catch { threw = true; }
  expect(threw).toBe(true);
});
