import { spyOn } from "bun:test";
import { join } from "node:path";
import type { EngineSettings, SettingsView } from "@agentic/contracts";
import { hostEnv, readTextAsync, writeFileAtomic } from "@agentic/kernel";
import { _resetMemo, createSecretStore, KEYCHAIN_SERVICE, testKeychain, type ApiKeyName } from "../domains/secrets/index.js";
import { applySettingsUnderEnv, SettingsStore } from "../domains/settings/index.js";
import { seedTestToken } from "./test-token.js";

type StartOptions = NonNullable<Parameters<typeof import("./index.js").startDaemon>[4]>;

const delta = (d: object, finish: string | null): string => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`;

export interface Sent {
  origin: string;
  path: string;
  headers: Headers;
}

export class SavedKeysDaemon {
  readonly sent: Sent[] = [];
  readonly file: string;
  port = 0;
  private readonly before = { dir: hostEnv()["AGENTIC_DATA_DIR"], embedding: hostEnv()["EMBEDDING_PROVIDER"] };
  private readonly accounts = new Set<string>();
  private readonly network: { mockRestore(): void };
  private server: ReturnType<typeof import("./index.js").startDaemon> | undefined;
  private readonly token: string;

  constructor(private readonly dir: string, file: object) {
    this.token = seedTestToken(dir);
    this.file = join(dir, "settings.json");
    writeFileAtomic(this.file, JSON.stringify(file), { mode: 0o600, temp: "fixed" });
    const real = globalThis.fetch;
    const answer = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === "127.0.0.1") return real(input, init);
      this.sent.push({ origin: url.origin, path: url.pathname, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) });
      return Promise.resolve(new Response(`${delta({ role: "assistant", content: "ok" }, null)}${delta({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
    };
    this.network = spyOn(globalThis, "fetch").mockImplementation(answer as typeof fetch);
  }

  async keep(account: string, value: string): Promise<void> {
    this.accounts.add(account);
    await testKeychain()!.set(KEYCHAIN_SERVICE, account, value);
  }

  kept(account: string): string | undefined {
    const r = testKeychain()!.get(KEYCHAIN_SERVICE, account);
    return r.ok ? r.value : undefined;
  }

  async start(opts: StartOptions = {}): Promise<void> {
    await this.server?.stop(true);
    _resetMemo();
    Object.assign(hostEnv(), { AGENTIC_DATA_DIR: this.dir, EMBEDDING_PROVIDER: "none" });
    const settings = new SettingsStore(this.dir);
    const env: Record<string, string | undefined> = {};
    const bootLayer = applySettingsUnderEnv(settings.get(), env, settings.modelsUnread());
    const { startDaemon } = await import("./index.js");
    const secrets = createSecretStore();
    const setKey = (name: ApiKeyName, value: string) => (this.accounts.add(name), secrets.set(name, value));
    this.server = startDaemon(0, undefined, undefined, null, { env, settings, bootLayer, setKey, ...opts });
    this.port = this.server.port!;
  }

  async onDisk(): Promise<{ serverKeys?: unknown }> {
    return JSON.parse(await readTextAsync(this.file)) as { serverKeys?: unknown };
  }

  auth(): { authorization: string } {
    return { authorization: `Bearer ${this.token}` };
  }

  call(method: string, path: string, body?: unknown, headers: Record<string, string> = this.auth()): Promise<Response> {
    return fetch(`http://127.0.0.1:${this.port}${path}`, { method, headers: { ...headers, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }

  async view(): Promise<SettingsView> {
    return (await (await this.call("GET", "/settings")).json()) as SettingsView;
  }

  async change(edit: (s: EngineSettings & Record<string, unknown>) => void): Promise<SettingsView> {
    const { settings } = await this.view();
    const next = structuredClone(settings) as EngineSettings & Record<string, unknown>;
    edit(next);
    const res = await this.call("PUT", "/settings", next);
    if (!res.ok) throw new Error(`settings were not saved: ${await res.text()}`);
    return (await res.json()) as SettingsView;
  }

  async state(provider: string): Promise<string | undefined> {
    return (await this.view()).status.keys.find((k) => k.provider === provider)?.state;
  }

  async turn(): Promise<Sent[]> {
    const from = this.sent.length;
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [this.token] });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hello", client_session_id: crypto.randomUUID() })));
        ws.addEventListener("message", (e: MessageEvent) => String(e.data).includes("session_end") && resolve());
        ws.addEventListener("error", () => reject(new Error("socket failed")));
        ws.addEventListener("close", () => reject(new Error("socket closed before the turn ended")));
      });
    } finally {
      ws.close();
    }
    return this.sent.slice(from);
  }

  async stop(): Promise<void> {
    await this.server?.stop(true);
    this.network.mockRestore();
    for (const account of this.accounts) await testKeychain()!.delete(KEYCHAIN_SERVICE, account);
    _resetMemo();
    for (const [name, value] of [["AGENTIC_DATA_DIR", this.before.dir], ["EMBEDDING_PROVIDER", this.before.embedding]] as const) {
      if (value === undefined) delete hostEnv()[name];
      else hostEnv()[name] = value;
    }
  }
}
