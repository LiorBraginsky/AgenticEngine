import { Database } from "bun:sqlite";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Installation, localModelSettings, waitFor, type Daemon } from "../safety-net/harness.js";
import { ScriptedModel } from "../safety-net/scripted-model.js";

type View = { due: Array<{ id: string; ritualId: string; status: string }> };

const pad = (n: number): string => String(n).padStart(2, "0");

let model: ScriptedModel | undefined;
let inst: Installation | undefined;
let d: Daemon;
let runId: string;

beforeAll(async () => {
  model = new ScriptedModel(() => ({ text: "ok" }));
  inst = new Installation({ settings: localModelSettings(model.baseUrl) });
  const first = await inst.start();
  const at = new Date(Date.now() - 60_000);
  at.setSeconds(0, 0);
  const made = await first.api<{ ritual: { id: string } }>("POST", "/rituals", { name: "Skip me", times: [`${pad(at.getHours())}:${pad(at.getMinutes())}`], enabled: true });
  if (made.status !== 200) throw new Error(`could not make the ritual (${made.status})`);
  await inst.stop();
  const db = new Database(join(inst.dataDir, "rituals.sqlite"));
  try {
    const moved = db.query("UPDATE meta SET value = ? WHERE key = 'scheduler.lastTick'").run(String(at.getTime() - 1_000));
    if (moved.changes !== 1) throw new Error("the scheduler has no last pass to move");
  } finally {
    db.close();
  }
  d = await inst.start();
  const view = await waitFor("the occurrence to be a due run", async () => {
    const v = await d.api<View>("GET", "/rituals");
    return v.body.due.find((r) => r.ritualId === made.body.ritual.id);
  });
  runId = view.id;
}, 60_000);

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

test("the skip route skips a due run, then refuses to skip it again", async () => {
  const skipped = await d.api("POST", `/rituals/runs/${runId}/skip`, {});
  expect(skipped).toEqual({ status: 200, body: { ok: true } });
  const again = await d.api("POST", `/rituals/runs/${runId}/skip`, {});
  expect(again).toEqual({ status: 409, body: { error: "not_skippable" } });
  const view = await d.api<View>("GET", "/rituals");
  expect(view.body.due.map((r) => r.id)).not.toContain(runId);
});

test("without the token the skip route is refused", async () => {
  const res = await d.request("POST", `/rituals/runs/${runId}/skip`, { token: null, json: {} });
  expect([res.status, await res.text()]).toEqual([401, '{"error":"Unauthorized"}']);
});
