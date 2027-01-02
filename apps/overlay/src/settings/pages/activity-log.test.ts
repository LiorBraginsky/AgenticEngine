import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { sampleView } from "../fixtures.test-util.js";
import type { SettingsView } from "../types.js";
import { activityLog } from "./activity-log.js";
import type { PageContext } from "./page.js";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  document.body.replaceChildren();
});

test("the activity log calls the model by the name this person sees in the lists", async () => {
  const settings: SettingsView = sampleView();
  settings.settings.myModels = [{ ref: "xai:grok-4.7", name: "Grok 4.7" }];
  settings.catalog.providers.push({ vendor: "xai", label: "xAI (Grok)", name: "Grok", connection: "api-key", keyProvider: "model:xai", suggestedModels: ["grok-4.7"] });
  const turns = { whoAnswers: { agent: "llm", brain: "xai:grok-4.7" }, voice: { enabled: false, stt: "s", tts: {} }, recentTurns: [{ at: "2026-12-10T22:00:02Z", kind: "answered", agent: "llm", model: "xai:grok-4.7", ok: true, ms: 1000 }] };
  const replies: Record<string, unknown> = { "/settings": settings, "/settings/turns": turns };
  const fetchFn = async (url: string): Promise<Response> => {
    const body = replies[new URL(url).pathname];
    return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
  };
  const host = document.createElement("main");
  document.body.append(host);
  const unused = (): never => {
    throw new Error("the activity log must not need this");
  };
  const ctx: PageContext = { api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, head: document.createElement("header"), controller: unused, open: unused, rename: unused };
  activityLog.mount!(host, ctx);
  for (let i = 0; i < 50; i++) await Promise.resolve();
  expect(host.querySelector(".al-rows .field-label")?.textContent).toBe("Grok 4.7");
});
