import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURE_SERVER_PATH } from "./fixtures/stdio-fixture-server.js";
import { ConnectorManager, parseTools } from "./manager.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";
import { TaskConnectors } from "./task-connectors.js";

let dir: string;
let manager: ConnectorManager | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "task-connectors-"));
});
afterEach(async () => {
  await manager?.closeAll();
  manager = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const never = new AbortController().signal;

async function setup(args: string[] = [FIXTURE_SERVER_PATH]) {
  const secrets = createMemoryConnectorSecrets();
  const store = new ConnectorStore({ dataDir: dir, secrets });
  await store.add({ name: "Fixture", transport: { type: "stdio", command: process.execPath, args } });
  manager = new ConnectorManager({ store, port: () => 7777 });
  const reopened = (): TaskConnectors => new TaskConnectors(new ConnectorStore({ dataDir: dir, secrets }), manager!);
  return { store, manager, tasks: new TaskConnectors(store, manager), reopened };
}

test("destructiveHint is read; without it, or with a wrong type, a tool is kept and not destructive", () => {
  const marked = (annotations: unknown) => parseTools([{ name: "t", annotations }])[0];
  expect(marked({ destructiveHint: true })).toMatchObject({ destructive: true, readOnly: false });
  for (const other of [{ destructiveHint: false }, { destructiveHint: "yes" }, {}, undefined]) expect(marked(other)).not.toHaveProperty("destructive");
});

test("the list tells what the person chose from what is only the default, and leaves out what is off", async () => {
  const { store, tasks } = await setup();
  store.update("fixture", { tools: { get_weather: "ask", big_output: "off" } });
  const list = await tasks.list(never);
  expect(list.map((t) => [t.callName, t.choice, t.readOnly, t.local])).toEqual([
    ["fixture__get_weather", "ask", true, true],
    ["fixture__delete_file", null, false, true],
    ["fixture__show_dashboard", null, true, true],
  ]);
});

test("a call reaches the connector, and a removed or replaced one is not called", async () => {
  const { store, tasks } = await setup();
  const [weather] = await tasks.list(never);
  const key = weather!.connectorKey;
  expect(await tasks.call(key, "get_weather", { city: "Lviv" }, never)).toEqual({ sent: true, text: "Sunny in Lviv, 21C", isError: false });
  for (const args of [[FIXTURE_SERVER_PATH, "other"], [FIXTURE_SERVER_PATH]]) {
    await store.remove("fixture");
    await store.add({ name: "Fixture", transport: { type: "stdio", command: process.execPath, args } });
    expect((await tasks.list(never))[0]!.connectorKey).not.toBe(key);
    expect(tasks.find(key, "get_weather")).toBeUndefined();
    expect(tasks.allow(key, "get_weather")).toBe(false);
    expect(await tasks.call(key, "get_weather", { city: "Lviv" }, never)).toEqual({ sent: false, problem: "the connector was removed or turned off" });
  }
});

test("the key of a connector is the same after a restart, and Always allow is saved unless the tool is off", async () => {
  const { store, tasks, reopened } = await setup();
  const key = (await tasks.list(never))[0]!.connectorKey;
  expect(reopened().find(key, "delete_file")).toMatchObject({ choice: null });
  expect(tasks.allow(key, "delete_file")).toBe(true);
  expect(tasks.find(key, "delete_file")).toMatchObject({ choice: "auto" });
  store.update("fixture", { tools: { delete_file: "off" } });
  expect(tasks.allow(key, "delete_file")).toBe(false);
  expect(await tasks.call(key, "delete_file", { path: "x" }, never)).toEqual({ sent: false, problem: "the person turned this tool off" });
});

test("a card about a connector added since the start of Engine still fits it after a restart", async () => {
  const { store, tasks, reopened } = await setup();
  await store.remove("fixture");
  await store.add({ name: "Fixture", transport: { type: "stdio", command: process.execPath, args: [FIXTURE_SERVER_PATH] } });
  const key = (await tasks.list(never))[0]!.connectorKey;
  const after = reopened();
  expect(after.find(key, "delete_file")).toMatchObject({ tool: "delete_file" });
  expect(after.allow(key, "delete_file")).toBe(true);
  expect(after.find(key.replace("@", "@x"), "delete_file")).toBeUndefined();
});

test("a tool is away while its enabled connector is not connected, and only then", async () => {
  const { store, tasks } = await setup();
  expect([tasks.away("fixture__get_weather"), tasks.away("other__get_weather")]).toStrictEqual(["Fixture", undefined]);
  await tasks.list(never);
  expect(tasks.away("fixture__get_weather")).toBeUndefined();
  store.update("fixture", { enabled: false });
  await manager!.closeAll();
  expect(tasks.away("fixture__get_weather")).toBeUndefined();
});

test("a connector that did not connect once is not waited for again, and its tools return when it does", async () => {
  const waits: PromiseWithResolvers<boolean>[] = [];
  const { store, manager: real } = await setup();
  let ready = false;
  const slow = Object.assign(Object.create(real) as ConnectorManager, {
    readyWithin: () => {
      const wait = Promise.withResolvers<boolean>();
      waits.push(wait);
      return wait.promise;
    },
    status: () => ({ status: ready ? "ready" : "connecting" }),
    cachedTools: () => parseTools([{ name: "get_weather" }]),
  });
  const tasks = new TaskConnectors(store, slow);
  const first = tasks.list(never);
  waits[0]!.resolve(false);
  expect(await first).toStrictEqual([]);
  expect(await tasks.list(never)).toStrictEqual([]);
  const forCall = tasks.list(never, "fixture__get_weather");
  for (let i = 0; i < 20; i++) await Promise.resolve();
  ready = true;
  waits[2]!.resolve(true);
  expect(await forCall).toHaveLength(1);
  const again = tasks.list(never);
  ready = false;
  waits[3]!.resolve(false);
  expect(await again).toStrictEqual([]);
});

test("a connector that never answers does not hold a stopped task", async () => {
  const { tasks } = await setup(["-e", "setInterval(() => {}, 1000)"]);
  const stop = new AbortController();
  const list = tasks.list(stop.signal);
  stop.abort();
  expect(await list).toEqual([]);
});

test("a tool set back to Default loses the choice of the person", async () => {
  const { store, manager: m, tasks } = await setup();
  await tasks.list(never);
  const shown = (rec = store.get("fixture")!): unknown[] => {
    const view = m.view(rec);
    return [view.tools.find((t) => t.name === "delete_file")?.policy, view.default_tools?.includes("delete_file")];
  };
  expect(shown()).toEqual(["ask", true]);
  expect(shown(store.update("fixture", { tools: { delete_file: "auto" } }))).toEqual(["auto", false]);
  expect(shown(store.update("fixture", { default_tools: ["delete_file"] }))).toEqual(["ask", true]);
});
