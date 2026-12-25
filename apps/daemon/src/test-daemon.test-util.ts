import { hostEnv } from "@agentic/kernel";
import type { ConnectorManager, ConnectorStore } from "../domains/connectors/index.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../domains/models/index.js";
import { seedTestToken } from "./test-token.js";

type StartDaemon = typeof import("./index.js").startDaemon;
type DaemonOptions = NonNullable<Parameters<StartDaemon>[4]>;
type TestEnv = Record<string, string>;

export interface TestDaemon {
  server: ReturnType<StartDaemon>;
  port: number;
  token: string;
}

export async function startTestDaemon(dataDir: string, env: TestEnv, load: () => Promise<StartDaemon> = loadDaemon): Promise<TestDaemon> {
  Object.assign(hostEnv(), { AGENTIC_DATA_DIR: dataDir, EMBEDDING_PROVIDER: hostEnv().EMBEDDING_PROVIDER ?? "none" }, env);
  const token = seedTestToken(dataDir);
  const startDaemon = await load();
  const server = startDaemon(0);
  return { server, port: server.port!, token };
}

export async function startSettingsDaemon(dataDir: string, saved: Record<string, unknown>, env: Record<string, string | undefined>, opts: DaemonOptions, provider?: Parameters<StartDaemon>[1]): Promise<TestDaemon> {
  const { SettingsStore, applySettingsUnderEnv } = await import("../domains/settings/index.js");
  const store = new SettingsStore(dataDir);
  if (!store.save(saved).ok) throw new Error("could not save the test settings");
  const token = seedTestToken(dataDir);
  const bootLayer = applySettingsUnderEnv(store.get(), env);
  const startDaemon = await loadDaemon();
  const server = startDaemon(0, provider, undefined, null, { ...opts, env, settings: store, bootLayer });
  return { server, port: server.port!, token };
}

export const DONE = (stop: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason: stop, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });

type Connectors<M> = (port: () => number) => { store: ConnectorStore; manager: M };

export async function startConnectorDaemon<M extends ConnectorManager>(dataDir: string, connect: Connectors<M>, rounds: ModelEvent[][] = [[{ type: "text", delta: "hi" }, DONE("end")]]) {
  const env = hostEnv();
  const prev = { AGENTIC_DATA_DIR: env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: env.EMBEDDING_PROVIDER, LLM_PROVIDER: env.LLM_PROVIDER };
  Object.assign(env, { AGENTIC_DATA_DIR: dataDir, EMBEDDING_PROVIDER: "none", LLM_PROVIDER: "mock" });
  let port = 0;
  const { store, manager } = connect(() => port);
  const opened: string[] = [];
  const model = scriptedModel(rounds);
  const { createBrainProvider } = await import("../domains/providers/index.js");
  const provider = createBrainProvider({ modelClient: model.client, connectorToolPort: manager });
  const token = seedTestToken(dataDir);
  const startDaemon = await loadDaemon();
  const server = startDaemon(0, provider, undefined, null, { connectors: { store, manager }, openLink: (u) => opened.push(u) });
  port = server.port!;
  const stop = async () => {
    await server.stop(true);
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  };
  const base = `http://127.0.0.1:${port}`;
  const api = (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return fetch(`${base}${path}`, { ...init, headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  };
  return { port, token, base, api, store, manager, opened, requests: model.requests, stop };
}

export async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("condition not met before deadline");
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function loadDaemon(): Promise<StartDaemon> {
  return (await import("./index.js")).startDaemon;
}

function scriptedModel(rounds: ModelEvent[][]) {
  const requests: ModelRequest[] = [];
  let i = 0;
  const client: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      for (const e of rounds[Math.min(i++, rounds.length - 1)]!) yield e;
    },
  };
  return { client, requests };
}
