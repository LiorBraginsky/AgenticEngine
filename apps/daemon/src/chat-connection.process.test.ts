import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { seedTestToken } from "./test-token.js";

const MADE_UP = join(import.meta.dir, "../../../test-setup/fixtures/made-up-connection.ts");
const KEY = ["not", "a", "real", "key"].join("-");
const DAEMON = `
  const { startDaemon } = await import(${JSON.stringify(join(import.meta.dir, "index.ts"))});
  const { createSecretStore } = await import(${JSON.stringify(join(import.meta.dir, "../domains/secrets/index.ts"))});
  const server = startDaemon(0, undefined, undefined, null, { setKey: (name, value) => createSecretStore().set(name, value) });
  console.log("PORT " + server.port + " ");
`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function daemonWithMadeUp(madeUpServer: string): Promise<{ port: number; token: string }> {
  const home = mkdtempSync(join(tmpdir(), "chat-connection-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const token = seedTestToken(home);
  const proc = Bun.spawn(["bun", `--preload=${MADE_UP}`, "-e", DAEMON], { env: daemonEnv({ home, dataDir: home, port: 0 }, { MADE_UP_SERVER: madeUpServer }), stdout: "pipe", stderr: "ignore" });
  const port = Promise.withResolvers<number>();
  const pump = (async () => {
    let out = "";
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
      out += chunk;
      const found = /^PORT (\d+) /m.exec(out)?.[1];
      if (found !== undefined) port.resolve(Number(found));
    }
    port.reject(new Error(`the daemon ended before it listened: ${out}`));
  })();
  cleanups.push(async () => {
    proc.kill("SIGKILL");
    await Promise.all([proc.exited, pump]);
  });
  return { port: await port.promise, token };
}

function turn(port: number, token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    cleanups.push(() => ws.close());
    let seen = "";
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hello", client_session_id: "c" })));
    ws.addEventListener("message", (e: MessageEvent) => {
      seen += `${String(e.data)}\n`;
      if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve(seen);
    });
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
}

test("a chat connection that is only added to the list is offered in Settings, takes a key, lists its models and answers", async () => {
  const asked: [path: string, authorization: string | null, body: string][] = [];
  const vendor = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      asked.push([pathname, req.headers.get("authorization"), await req.text()]);
      return pathname === "/models" ? Response.json(["mu-1", "mu-2"]) : new Response("Hello from the made-up AI.");
    },
  });
  cleanups.push(() => vendor.stop(true));
  const { port, token } = await daemonWithMadeUp(`http://127.0.0.1:${vendor.port}`);
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  const key = (state: string) => ({ name: "MODEL_MADE_UP_API_KEY", label: "Made Up", provider: "model:made-up", setCommand: "bun run --cwd apps/daemon keychain-set model:made-up", state });
  const ok = (body: Record<string, unknown>) => ({ status: 200, body: expect.objectContaining(body) });
  const withKey = (state: string) => ok({ status: expect.objectContaining({ keys: expect.arrayContaining([key(state)]) }) });

  const offered = await call("GET", "/settings");
  expect(offered).toEqual(ok({
    catalog: expect.objectContaining({
      providers: expect.arrayContaining([{ vendor: "made-up", connection: "api-key", keyProvider: "model:made-up", label: "Made Up (API key)", suggestedModels: ["mu-1"], modelNames: { "mu-1": "Mu One" } }]),
    }),
  }));
  expect(offered).toEqual(withKey("missing"));

  expect(await call("POST", "/settings/key", { provider: "model:made-up", value: KEY })).toEqual(withKey("present"));
  expect(await call("GET", "/settings/remote-models?provider=made-up")).toEqual({
    status: 200,
    body: { reachable: true, models: [{ id: "mu-1", name: "Mu One", free: false, inPrice: 3, outPrice: 6 }, { id: "mu-2", name: "mu-2", free: false }] },
  });

  const chosen = await call("PUT", "/settings", { agent: "llm", models: { brain: "made-up:mu-1" } });
  expect(chosen).toEqual(ok({ status: expect.objectContaining({ running: expect.objectContaining({ brain: { ref: "made-up:mu-1", error: null } }) }) }));
  expect(await turn(port, token)).toContain("Hello from the made-up AI.");
  expect(asked).toEqual([["/models", `Bearer ${KEY}`, ""], ["/chat", `Bearer ${KEY}`, "mu-1"]]);
  expect(await call("GET", "/settings/usage")).toEqual(ok({ rows: [expect.objectContaining({ provider: "made-up", model: "mu-1", billing: "metered", cost: { usd: 9, unknownCalls: 0 } })] }));
}, 30_000);
