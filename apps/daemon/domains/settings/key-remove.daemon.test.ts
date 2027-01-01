import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SavedKeysDaemon } from "../../src/saved-keys.test-util.js";
import { createRoleModelClient } from "../models/index.js";
import { KEYCHAIN_SERVICE, removeKey, testKeychain } from "../secrets/index.js";
import { waitFor } from "../../src/test-daemon.test-util.js";
import { PROVIDERS } from "./catalog.js";

const ROUTE = "/settings/key/remove";
const ROUTER = PROVIDERS.find((p) => p.endpoint !== undefined)!.endpoint!;
const at = (baseUrl: string) => ({ baseUrl, profile: "generic" as const });
const SERVERS = { lab: at("https://lab.invalid/v1"), [ROUTER.name]: at(ROUTER.baseUrl), here: at("http://127.0.0.1:9/v1") };
const SERVICES: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  "model:xai": "MODEL_XAI_API_KEY",
  "compat:lab": "COMPAT_LAB_API_KEY",
  [`compat:${ROUTER.name}`]: `COMPAT_${ROUTER.name.toUpperCase()}_API_KEY`,
};
const OTHERS = ["COMPAT_GONE_API_KEY", "SPEECH_SONIOX_API_KEY", "CHATGPT_OAUTH", "CHATGPT_OAUTH_a0", "CHATGPT_HOST_ID", "connector.notes.oauth", "connector.notes.header.Authorization", "connector.notes.env.TOKEN"];
const ALL = [...Object.values(SERVICES), ...OTHERS];
const KEY = ["test", "disconnect", "not-a-real-key"].join("-");

let dir: string;
let d: SavedKeysDaemon;
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
  await d.stop();
  rmSync(dir, { recursive: true, force: true });
});

function setEnv(next: Record<string, string>): void {
  const before = Object.keys(next).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, next);
  cleanup.push(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

async function daemon(file: object = { endpoints: SERVERS }): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "key-remove-"));
  d = new SavedKeysDaemon(dir, file);
  for (const account of ALL) await d.keep(account, KEY);
  await d.start({ removeKey });
}
const kept = (): string[] => ALL.filter((a) => d.kept(a) !== undefined);
const addressOf = (provider: unknown): string | undefined => Object.entries(SERVERS).find(([name]) => provider === `compat:${name}`)?.[1].baseUrl;
const remove = async (provider: unknown, address = addressOf(provider)) => {
  const res = await d.call("POST", ROUTE, { provider, address });
  return { status: res.status, body: (await res.json()) as { error?: string; detail?: string; status?: { keys: { provider: string; state: string; inEnv?: true }[] } } };
};

test("each service loses exactly its own key, and a second press is harmless", async () => {
  await daemon();
  const left = new Set(ALL);
  for (const [provider, account] of Object.entries(SERVICES)) {
    left.delete(account);
    for (const press of [1, 2]) {
      const { status, body } = await remove(provider);
      expect([press, status, body.status?.keys.find((k) => k.provider === provider)?.state]).toEqual([press, 200, "missing"]);
      expect(kept()).toEqual([...left]);
    }
  }
  expect(kept()).toEqual(OTHERS);
});

test("anything that is not a listed service is refused, and nothing is deleted", async () => {
  await daemon();
  for (const provider of ["connector.notes.oauth", "connector:notes", "chatgpt", "CHATGPT_OAUTH", "speech:soniox", "speech:custom", "compat:gone", "compat:here", "compat:lab-0123456789abcdef", "OPENAI_API_KEY", "", "x".repeat(101), 5, null]) {
    expect((await remove(provider)).status).toBe(400);
  }
  expect((await d.call("POST", ROUTE, { provider: "openai", name: "CHATGPT_OAUTH" })).status).toBe(400);
  const outside = (headers: Record<string, string>) => d.call("POST", ROUTE, { provider: "openai" }, headers).then((r) => r.status);
  expect([await outside({}), await outside({ ...d.auth(), origin: "https://evil.example" })]).toEqual([401, 403]);
  expect(kept()).toEqual(ALL);
});

test("a server that moved since the person saw it keeps its key, and a request without an address deletes nothing", async () => {
  await daemon();
  const moved = "https://moved.invalid/v1";
  await d.change((s) => { s.endpoints["lab"] = at(moved); });
  const saved = await d.call("POST", "/settings/key", { provider: "compat:lab", value: KEY, address: moved });
  const account = ((await saved.json()) as { status: { keys: { provider: string; name: string }[] } }).status.keys.find((k) => k.provider === "compat:lab")!.name;
  const everything = (): (string | undefined)[] => [...ALL, account].map((a) => d.kept(a));
  const before = everything();
  expect(await remove("compat:lab")).toMatchObject({ status: 409, body: { error: "address_changed" } });
  expect((await d.call("POST", ROUTE, { provider: "compat:lab" })).status).toBe(400);
  expect([everything(), before.includes(undefined)]).toStrictEqual([before, false]);
  expect([(await remove("compat:lab", "https://MOVED.invalid:443/other")).status, d.kept(account), d.kept("COMPAT_LAB_API_KEY")]).toStrictEqual([200, undefined, KEY]);
});

test("a key that stays, or can't be checked, is told as such and never as deleted", async () => {
  await daemon();
  const del = spyOn(testKeychain()!, "delete").mockResolvedValue(undefined);
  cleanup.push(() => del.mockRestore());
  expect(await remove("google")).toMatchObject({ status: 422, body: { error: "not_removed", detail: "The key is still in your Keychain. Try again, or delete GOOGLE_API_KEY in Keychain Access." } });
  expect(await d.state("google")).toBe("present");
  const get = spyOn(testKeychain()!, "get").mockReturnValue({ ok: false, reason: "acl_denied" });
  cleanup.push(() => get.mockRestore());
  const { status, body } = await remove("google");
  expect([status, body.error]).toEqual([422, "not_checked"]);
  expect(JSON.stringify(body)).not.toContain(KEY);
});

test("after a key is deleted, the answer, a voice, and a model a task already holds send nothing with it", async () => {
  await daemon({ models: { brain: "xai:grok-4", fast: null, memory: null }, voice: { mode: "cloud", cloud: { services: ["xai"] } } });
  const held = createRoleModelClient("brain", { env: { AGENTIC_MODEL_BRAIN: "xai:grok-4" } });
  const task = async (): Promise<string[]> => {
    const kinds: string[] = [];
    for await (const e of held.stream({ system: "", messages: [{ role: "user", content: "go" }], maxTokens: 10 })) kinds.push(e.type === "error" ? e.kind : e.type);
    return kinds;
  };
  const use = async () => {
    const from = d.sent.length;
    await d.turn();
    const inTurn = d.sent.length;
    await d.call("GET", "/settings/voice-services/voices?service=xai");
    const inVoice = d.sent.length;
    const inTask = await task();
    return { sent: [inTurn - from > 0, inVoice - inTurn > 0, d.sent.length - inVoice > 0], keys: [...new Set(d.sent.slice(from).map((s) => s.headers.get("authorization")))], inTask };
  };
  expect(await use()).toMatchObject({ sent: [true, true, true], keys: [`Bearer ${KEY}`] });
  expect((await remove("model:xai")).status).toBe(200);
  expect(await use()).toEqual({ sent: [false, false, false], keys: [], inTask: ["auth"] });
});

test("memory lets go of its copy of a deleted key at once", async () => {
  setEnv({ MEMORY_PROVIDER: "smart" });
  await daemon({ endpoints: SERVERS, models: { brain: "openai-compat:m@lab", fast: null, memory: "xai:grok-4" }, memory: { facts: "on" } });
  const memoryAsks = async (): Promise<string[]> => {
    const from = d.sent.length;
    await d.turn();
    await waitFor(async () => (d.sent.length - from > 1 ? true : undefined));
    return d.sent.slice(from + 1).map((s) => s.origin);
  };
  expect(await memoryAsks()).toContain("https://api.grok.com");
  await remove("model:xai");
  expect(new Set(await memoryAsks())).toEqual(new Set(["https://lab.invalid"]));
});

test("a key that still comes from the environment is marked, and the Keychain item is deleted all the same", async () => {
  await daemon();
  setEnv({ AGENTIC_ENV: "dev", GOOGLE_API_KEY: ["env", KEY].join("-") });
  const google = async () => (await d.view()).status.keys.find((k) => k.provider === "google");
  expect(await google()).not.toHaveProperty("inEnv");
  const { status, body } = await remove("google");
  expect([status, body.status?.keys.find((k) => k.provider === "google")]).toMatchObject([200, { state: "present", inEnv: true }]);
  expect(testKeychain()!.get(KEYCHAIN_SERVICE, "GOOGLE_API_KEY").ok).toBe(false);
});

test("a key is deleted only after the one being saved is stored, so the last press wins", async () => {
  await daemon();
  const saving = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  const steps: string[] = [];
  await d.start({
    removeKey: async (name) => (steps.push("delete"), removeKey(name)),
    setKey: async (name, value) => {
      asked.resolve();
      await saving.promise;
      steps.push("save");
      return testKeychain()!.set(KEYCHAIN_SERVICE, name, value);
    },
  });
  const saved = d.call("POST", "/settings/key", { provider: "openai", value: KEY });
  await asked.promise;
  const removed = remove("openai");
  await d.view();
  saving.resolve();
  expect([(await saved).status, (await removed).status, steps, d.kept("OPENAI_API_KEY")]).toStrictEqual([200, 200, ["save", "delete"], undefined]);
});
