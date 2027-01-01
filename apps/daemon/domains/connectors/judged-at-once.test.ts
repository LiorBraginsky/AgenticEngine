import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalogConnector, CatalogEntry, macControlEntry } from "./catalog.js";
import type { ApprovedCall } from "./connector-plane.js";
import { ConnectorGate } from "./gate.js";
import { createMemoryConnectorSecrets } from "./secrets.js";
import { ConnectorStore } from "./store.js";

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dir, "../../../../packages/mac-helpers/control/fixtures", name), "utf8"));
const pressed = { content: [{ type: "text", text: "Pressed." }], isError: false };

let dir: string;
let gate: ConnectorGate;
let calls: string[];
let press: ApprovedCall;
let judging: () => void;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "judged-"));
  [calls, judging] = [[], () => undefined];
  const entry = CatalogEntry.parse(macControlEntry(join(dir, "mac-control"))[0]);
  const store = new ConnectorStore({ dataDir: dir, secrets: createMemoryConnectorSecrets() });
  const built = buildCatalogConnector(entry, {});
  if (!built.ok) throw new Error(built.message);
  await store.add(built.body);
  const answers: Record<string, unknown> = { press: fixture("second-look.json"), look_final: fixture("look-final.json") };
  const callChecked = async (_: string, tool: string) => (calls.push(tool), { ok: true as const, result: answers[tool] ?? pressed });
  gate = new ConnectorGate({ store, catalog: [entry], now: Date.now, connectors: { callChecked, readyWithin: async () => true } });
  gate.canBeTakenBack = async () => false;
  gate.whatItDoes = async () => (judging(), { does: "safe" });
  gate.askedFor = { work: async () => true, sending: async () => true };
  press = { threadId: "t", connectorId: store.list()[0]!.id, toolName: "press", arguments: { app: "Chats", name: "Ann", element: "1-4" }, said: { now: "open Ann", before: [], engine: "" } };
});
afterEach(() => {
  gate.work.end();
  rmSync(dir, { recursive: true, force: true });
});

test("a press that needs a second look is judged at once, and a harmless one is done without another answer of the model", async () => {
  expect(await gate.run(press, 20_000)).toEqual({ ok: true, result: pressed });
  expect(calls).toEqual(["press", "look_final", "press_final"]);
});

test("what sends, deletes or pays, and what could not be judged, goes back to the model with nothing pressed", async () => {
  for (const does of [async () => ({ does: "sends", line: "Ann" }) as const, async () => ({ does: "final" }) as const, () => Promise.reject(new Error("no answer"))]) {
    calls = [];
    gate.whatItDoes = does;
    expect(await gate.run(press, 20_000)).toMatchObject({ ok: true, result: { isError: true } });
    expect(calls).toEqual(["press", "look_final"]);
  }
});

test("nothing is pressed when the user speaks, says more or stops while it is judged, or when nobody's words are known", async () => {
  for (const happens of [() => gate.work.speechBegan(), () => gate.work.userSpoke(), () => gate.work.end()]) {
    judging = happens;
    expect(await gate.run(press, 20_000)).toMatchObject({ ok: true, result: { isError: true } });
  }
  judging = () => undefined;
  expect(await gate.run({ ...press, said: undefined }, 20_000)).toMatchObject({ ok: true, result: { isError: true } });
  expect(calls).not.toContain("press_final");
});

test("what can be taken back is pressed as before", async () => {
  gate.canBeTakenBack = async () => true;
  await gate.run(press, 20_000);
  expect(calls.at(-1)).toBe("press_checked");
});
