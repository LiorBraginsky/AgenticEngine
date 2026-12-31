import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps, TurnsView } from "./api.js";
import { answererText, brainLabel, entryText, mountWhoPanel, type WhoPanel } from "./who-panel.js";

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

function mount(api: SettingsApiDeps) {
  host = document.createElement("section");
  document.body.appendChild(host);
  panel = mountWhoPanel(host, {
    api,
    labelFor: (id) => ({ "parakeet-tdt-0.6b-v3-uk": "Parakeet (UK)", "zonos3-mini": "ZONOS3-Mini", "macos-say": "macOS voice" })[id],
    isVisible: () => true,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => undefined,
  });
}

test("the offline test agent is named loudly, not as a model", async () => {
  mount(engine({ whoAnswers: { agent: "mock", brain: null }, voice, recentTurns: [] }).api);
  await panel!.refresh();
  const thinks = host.querySelector(".who-now li .who-v");
  expect(thinks?.textContent).toContain("Offline test agent");
  expect(thinks?.classList.contains("who-alarm")).toBe(true);
  expect(host.textContent).toContain("Parakeet (UK)");
  expect(host.textContent).toContain("ZONOS3-Mini");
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
  const lines = [...host.querySelectorAll("[data-who-log] li")].map((li) => li.textContent ?? "");
  expect(lines[0]).toContain("Spoken by macOS voice instead of ZONOS3-Mini");
  expect(host.querySelector("[data-who-log] li")?.classList.contains("who-bad")).toBe(true);
  expect(lines[1]).toContain("Answered by claude-sonnet-5-5 (Anthropic) in 2.4 s");
  expect(lines[2]).toContain("Heard by Parakeet (UK) (uk)");
  expect(timers.length).toBe(1);
});

test("the log opens on Show log and stays open, with the keyboard on the button, when the numbers refresh", async () => {
  mount(engine({ whoAnswers: { agent: "llm", brain: "anthropic:x" }, voice, recentTurns: [{ at: "2026-12-10T22:00:01Z", kind: "heard", stt: "s", lang: "uk" }] }).api);
  await panel!.refresh();
  const show = host.querySelector("button")!;
  const log = document.getElementById(show.getAttribute("aria-controls")!)!;
  expect([log.hidden, show.textContent]).toEqual([true, "Show log"]);
  show.focus();
  show.click();
  await panel!.refresh();
  expect([log.hidden, show.textContent, document.activeElement === show]).toEqual([false, "Hide log", true]);
  expect(log.querySelectorAll("[data-who-log] li")).toHaveLength(1);
});

test("an unreachable engine says so", async () => {
  mount(engine(() => json(500, {})).api);
  await panel!.refresh();
  expect(host.querySelector(".error")?.textContent).toBe("Engine unreachable — is it running?");
});

test("labels", () => {
  expect(brainLabel("openai-compat:gemma4:e4b@ollama")).toBe("gemma4:e4b@ollama (local / custom server)");
  expect(answererText({ agent: "llm", brain: "unconfigured (AGENTIC_MODEL_BRAIN is invalid: x)" }).alarm).toBe(true);
  expect(entryText({ at: "", kind: "answered", agent: "llm", model: "anthropic:x", ok: false, ms: 10, error: "provider_failure" }, (i) => i).bad).toBe(true);
});

test("a service this window has no name for is called what the catalogue calls it", () => {
  const providers = [
    { vendor: "xai", label: "xAI (Grok)", name: "Grok", connection: "api-key" as const, suggestedModels: [] },
    { vendor: "plain", label: "Plain AI", connection: "api-key" as const, suggestedModels: [] },
    { vendor: "google", label: "Google (Gemini)", name: "Gemini", connection: "api-key" as const, suggestedModels: [] },
  ];
  expect(["xai:grok-4.7", "plain:p", "google:g", "other:o"].map((ref) => brainLabel(ref, providers))).toEqual(["grok-4.7 (Grok)", "p (Plain AI)", "g (Google)", "o (other)"]);
  expect(answererText({ agent: "llm", brain: "xai:grok-4.7" }, providers).text).toBe("grok-4.7 (Grok)");
  expect(entryText({ at: "", kind: "answered", agent: "llm", model: "xai:grok-4.7", ok: true, ms: 1000 }, (i) => i, providers).text).toBe("Answered by grok-4.7 (Grok) in 1.0 s");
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

test("the full log is named inside Engine's data folder, wherever that folder is", async () => {
  mount(engine({ whoAnswers: null, voice, recentTurns: [] }).api);
  await panel!.refresh();
  expect(host.textContent).toContain("Full log: logs/turns.log in Engine's data folder");
  expect(host.textContent).not.toContain("~/");
});
