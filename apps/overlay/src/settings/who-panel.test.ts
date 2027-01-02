import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps, TurnsView } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import type { SettingsView } from "./types.js";
import { alarmText, dayOf, modelTitle, mountWhoPanel, turnLine, type WhoPanel } from "./who-panel.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function engine(view: TurnsView | (() => Response)) {
  const paths: string[] = [];
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url) => {
    paths.push(new URL(url).pathname);
    return typeof view === "function" ? view() : json(200, view);
  };
  return { paths, api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 } };
}

const voice = { enabled: true, stt: "parakeet-tdt-0.6b-v3-uk", tts: { uk: "zonos3-mini", en: "zonos3-mini", ru: "zonos3-mini" } };
let panel: WhoPanel | null = null;
let host: HTMLElement;
const timers: (() => void)[] = [];
afterEach(() => {
  panel?.destroy();
  panel = null;
  host?.remove();
  timers.length = 0;
});

function mount(api: SettingsApiDeps, view?: SettingsView) {
  host = document.createElement("section");
  document.body.appendChild(host);
  panel = mountWhoPanel(host, {
    api,
    labelFor: (id) => ({ "parakeet-tdt-0.6b-v3-uk": "Parakeet (UK)", "zonos3-mini": "ZONOS3-Mini", "macos-say": "macOS voice" })[id],
    view: () => view,
    isVisible: () => true,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => undefined,
  });
}

const rows = () => [...host.querySelectorAll(".al-rows li")].map((li) => [".field-label", ".hint", ".al-when"].map((c) => li.querySelector(c)?.textContent ?? ""));
const timeless = (row: string[] | undefined) => row?.map((t) => t.replace(/^\d\d:\d\d( [AP]M)?(, )?/, ""));

test("the offline test agent is named loudly, not as a model", async () => {
  mount(engine({ whoAnswers: { agent: "mock", brain: null }, voice, recentTurns: [{ at: "2026-12-10T22:00:02Z", kind: "answered", agent: "mock", model: null, ok: true, ms: 10 }] }).api);
  await panel!.refresh();
  expect(host.querySelector(".al-alarm")?.textContent).toBe("Offline test agent: no model answers you.");
  expect(timeless(rows()[0])).toEqual(["Offline test agent", "Answered you without a model", "0.0 s"]);
  expect(host.querySelector(".al-rows .error")).not.toBeNull();
});

test("the last turns: who heard, answered and spoke, and a stand-in voice is flagged", async () => {
  const e = engine({
    whoAnswers: { agent: "llm", brain: "anthropic:claude-sonnet-5-5" },
    voice,
    recentTurns: [
      { at: "2026-12-10T22:00:03Z", kind: "spoke", tts: "zonos3-mini", lang: "uk", fallback: "macos-say" },
      { at: "2026-12-10T22:00:02Z", kind: "answered", agent: "llm", model: "anthropic:claude-sonnet-5-5", ok: true, ms: 2400 },
      { at: "2026-12-10T22:00:01Z", kind: "heard", stt: "parakeet-tdt-0.6b-v3-uk", lang: "uk" },
    ],
  });
  mount(e.api);
  await panel!.refresh();
  expect(e.paths).toEqual(["/settings/turns"]);
  expect(rows().map(timeless)).toEqual([
    ["macOS voice", "Spoke in Ukrainian instead of ZONOS3-Mini, which did not load", ""],
    ["claude-sonnet-5-5", "Answered you", "2.4 s"],
    ["Parakeet (UK)", "Heard you in Ukrainian", ""],
  ]);
  expect([...host.querySelectorAll(".al-rows li")].map((li) => li.querySelector(".error") !== null)).toEqual([true, false, false]);
  expect(host.querySelector(".al-alarm")).toBeNull();
  expect(timers.length).toBe(1);
});

test("an answer without news leaves the rows as they are; a new turn redraws them", async () => {
  const view: TurnsView = { whoAnswers: { agent: "llm", brain: "anthropic:x" }, voice, recentTurns: [{ at: "2026-12-10T22:00:01Z", kind: "heard", stt: "s", lang: "uk" }] };
  mount(engine(view).api);
  await panel!.refresh();
  const first = host.querySelector(".al-rows li");
  await panel!.refresh();
  expect(host.querySelector(".al-rows li") === first).toBe(true);
  view.recentTurns = [{ at: "2026-12-10T22:00:04Z", kind: "voice-warning", message: "no microphone" }, ...view.recentTurns];
  await panel!.refresh();
  expect(rows().map((r) => r.slice(0, 2))).toEqual([["Voice problem", "no microphone"], ["s", "Heard you in Ukrainian"]]);
});

test("an unreachable engine says so", async () => {
  mount(engine(() => json(500, {})).api);
  await panel!.refresh();
  expect(host.querySelector(".error")?.textContent).toBe("Engine unreachable — is it running?");
});

test("alarms and titles", () => {
  expect(alarmText({ agent: "llm", brain: "unconfigured (AGENTIC_MODEL_BRAIN is invalid: x)" })).toContain("AGENTIC_MODEL_BRAIN is invalid");
  expect([alarmText({ agent: "llm", brain: null }), alarmText({ agent: "llm", brain: "a:b" }), alarmText(null)]).toStrictEqual(["No model answers you. Choose one in Models.", undefined, undefined]);
  const failed = turnLine({ at: "", kind: "answered", agent: "llm", model: "anthropic:x", ok: false, ms: 10, error: "provider_failure" }, () => undefined);
  expect([failed.isBad, failed.sub]).toEqual([true, "Failed to answer: provider_failure"]);
  const view = sampleView();
  view.settings.myModels = [{ ref: "anthropic:x", name: "My name for it" }];
  expect([modelTitle("anthropic:x", view), modelTitle("openai-compat:gemma4:e4b@ollama"), modelTitle(null)]).toEqual(["My name for it", "gemma4:e4b@ollama", "Unknown model"]);
});

test("turns stand under their day", () => {
  const now = new Date(2026, 11, 10, 12);
  expect([new Date(2026, 11, 10, 0, 5), new Date(2026, 11, 9, 23), new Date(2026, 11, 3)].map((d) => dayOf(d.toISOString(), now))).toEqual(["Today", "Yesterday", "December 3"]);
  expect(dayOf("nonsense", now)).toBe("Earlier");
});

test("why memory can't work is said loudly, once when it is the reason the model can't either", async () => {
  const view = sampleView();
  view.status.running.memory = { ref: null, error: "No key for the memory model" };
  mount(engine({ whoAnswers: { agent: "llm", brain: "anthropic:x" }, voice, recentTurns: [] }).api, view);
  await panel!.refresh();
  expect([...host.querySelectorAll(".al-alarm")].map((n) => n.textContent)).toEqual(["Memory: No key for the memory model"]);
  view.status.running.brain = { ref: null, error: "No key for the memory model" };
  await panel!.refresh();
  expect(host.querySelector(".al-alarm")).toBeNull();
});

test("the reply is checked: unknown or broken entries are dropped, a null voice map is refused", async () => {
  const { parseTurnsView } = await import("./api.js");
  const v = parseTurnsView({
    whoAnswers: { agent: "llm", brain: "anthropic:x" },
    voice: { enabled: true, stt: "s", tts: { uk: "a", en: 3 } },
    recentTurns: [{ at: "t", kind: "future-kind" }, { at: "t", kind: "spoke", tts: null, lang: "uk" }, { at: "t", kind: "heard", stt: "s", lang: "uk" }],
  });
  expect(v?.recentTurns).toEqual([{ at: "t", kind: "heard", stt: "s", lang: "uk" }]);
  expect(v?.voice.tts).toEqual({ uk: "a" });
  expect(parseTurnsView({ whoAnswers: null, voice: { stt: "s", tts: null }, recentTurns: [] })).toBeNull();
});

test("the full log is named with the row that opens it, never as a path", async () => {
  mount(engine({ whoAnswers: null, voice, recentTurns: [] }).api);
  await panel!.refresh();
  expect(host.textContent).toContain("Older turns are in turns.log: General, Show logs.");
  expect(host.textContent).not.toContain("~/");
});
