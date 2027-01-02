import type { SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings, KeyState, SettingsView } from "./types.js";
import type { Tell } from "./undo-notice.js";

const base = sampleView();
const [cloud, compat] = base.catalog.providers;
const [server = ""] = Object.keys(base.settings.endpoints);
const COMPAT = compat?.vendor ?? "";

export const ROUTER = "https://router.example/v1";
export const A = `${COMPAT}:maker/a@router`;
export const B = `${COMPAT}:maker/b@router`;
export const OURS = `${COMPAT}:maker/ours@router`;
export const LOCAL = `${COMPAT}:${compat?.suggestedModels[0] ?? ""}@${server}`;
export const DEFAULT = `${cloud?.vendor ?? ""}:${cloud?.suggestedModels[0] ?? ""}`;

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

export function routerView(models: Partial<EngineSettings> = {}, routerKey: KeyState = "present"): SettingsView {
  const v = sampleView();
  v.catalog.localServers = [
    { name: server, label: "Local app", baseUrl: "http://127.0.0.1:11434/v1", profile: "generic" },
    { name: "engine", label: "Engine", baseUrl: "http://127.0.0.1:47781/v1", profile: "generic", tools: true },
  ];
  v.catalog.providers.push({
    vendor: COMPAT, label: "Router (one key)", name: "Router", connection: "api-key", keyProvider: "compat:router", logo: "M0 0h24v24z",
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
  vendor: unknown;
}

export function fakeEngine(view: SettingsView): FakeEngine {
  const e: FakeEngine = {
    view,
    puts: [],
    down: false,
    vendor: { reachable: true, models: (cloud?.suggestedModels ?? []).map((id) => ({ id, name: id, free: false })) },
    remote: { reachable: true, models: [{ id: "maker/ours", name: "Ours", free: false }, { id: "maker/a", name: "Model A", free: false, maker: "Maker" }, { id: "maker/b", name: "Model B", free: true, maker: "Maker" }] },
    api: {
      baseUrl: "http://127.0.0.1:7777",
      token: "TOK",
      timeoutMs: 1000,
      fetchFn: (url, init) => {
        const json = (body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body)));
        if (e.down) return Promise.resolve(new Response("", { status: 500 }));
        const path = new URL(url).pathname;
        if (path === "/settings/remote-models") return json(url.includes("provider=") ? e.vendor : e.remote);
        if (path === "/settings/local-models") return json(url.includes(server) ? { reachable: true, models: compat?.suggestedModels } : { reachable: false, reason: "unreachable" });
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

export function noticeIn(host: HTMLElement): { tell: Tell; said(): string } {
  const box = document.createElement("div");
  box.dataset["toast"] = "";
  host.append(box);
  return {
    tell(notice) {
      box.replaceChildren();
      if (notice === null) return;
      const said = document.createElement("span");
      said.textContent = notice.text;
      box.append(said);
      if (notice.undo === undefined) return;
      const back = document.createElement("button");
      back.name = "toast-undo";
      back.textContent = "Undo";
      back.addEventListener("click", notice.undo);
      box.append(back);
    },
    said: () => box.querySelector("span")?.textContent ?? "",
  };
}
