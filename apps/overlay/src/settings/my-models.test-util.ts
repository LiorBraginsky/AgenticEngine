import type { SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings, KeyState, SettingsView } from "./types.js";

export const ROUTER = "https://router.example/v1";
export const A = "openai-compat:maker/a@router";
export const B = "openai-compat:maker/b@router";
export const OURS = "openai-compat:maker/ours@router";
export const LOCAL = "openai-compat:qwen3:8b@ollama";
export const DEFAULT = "anthropic:claude-sonnet-4-6";

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

export function routerView(models: Partial<EngineSettings> = {}, routerKey: KeyState = "present"): SettingsView {
  const v = sampleView();
  v.catalog.localServers = [
    { name: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" },
    { name: "engine", label: "Engine", baseUrl: "http://127.0.0.1:47781/v1", profile: "generic", tools: true },
  ];
  v.catalog.providers.push({
    vendor: "openai-compat", label: "Router (one key)", name: "Router", connection: "api-key", keyProvider: "compat:router", logo: "M0 0h24v24z",
    endpoint: { name: "router", baseUrl: ROUTER, profile: "generic" }, suggestedModels: ["maker/ours"], modelNames: { "maker/ours": "Ours" },
  });
  v.status.keys.push({ name: "ROUTER", label: "router", provider: "compat:router", setCommand: "", state: routerKey });
  v.settings = { ...v.settings, agent: "llm", endpoints: { ...v.settings.endpoints, router: { baseUrl: ROUTER, profile: "generic" } }, ...models };
  return v;
}

export interface FakeEngine {
  api: SettingsApiDeps;
  view: SettingsView;
  puts: EngineSettings[];
  down: boolean;
  remote: unknown;
}

export function fakeEngine(view: SettingsView): FakeEngine {
  const e: FakeEngine = {
    view,
    puts: [],
    down: false,
    remote: { reachable: true, models: [{ id: "maker/ours", name: "Ours", free: false }, { id: "maker/a", name: "Model A", free: false, maker: "Maker" }, { id: "maker/b", name: "Model B", free: true, maker: "Maker" }] },
    api: {
      baseUrl: "http://127.0.0.1:7777",
      token: "TOK",
      timeoutMs: 1000,
      fetchFn: (url, init) => {
        const json = (body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body)));
        if (e.down) return Promise.resolve(new Response("", { status: 500 }));
        const path = new URL(url).pathname;
        if (path === "/settings/remote-models") return json(e.remote);
        if (path === "/settings/local-models") return json(url.includes("ollama") ? { reachable: true, models: ["qwen3:8b"] } : { reachable: false, reason: "unreachable" });
        if (init?.method === "PUT" && typeof init.body === "string") {
          const settings = JSON.parse(init.body) as EngineSettings;
          e.puts.push(settings);
          e.view = { ...e.view, settings };
        }
        return json(e.view);
      },
    },
  };
  return e;
}
