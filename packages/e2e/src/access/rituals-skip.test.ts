/**
 * POST /rituals/runs/:id/skip exists on the real daemon (its own process, as the app starts it).
 *
 * A run is made only by the ritual scheduler, when a ritual's time passes on the real clock: a
 * ritual is set for the next minute, the daemon is stopped, and when that minute has passed it is
 * started again; its first scheduler pass records the occurrence it missed as a run due now. The
 * route skips that run (200), and a second skip gets the route's own refusal of a run that is no
 * longer due (409 not_skippable), an answer the rituals surface gives nowhere else.
 */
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
  // The next whole minute of the local clock (the scheduler reads ritual times as local time).
  const at = new Date(Date.now() + 60_000);
  at.setSeconds(0, 0);
  const made = await first.api<{ ritual: { id: string } }>("POST", "/rituals", { name: "Skip me", times: [`${pad(at.getHours())}:${pad(at.getMinutes())}`], enabled: true });
  if (made.status !== 200) throw new Error(`could not make the ritual (${made.status})`);
  await inst.stop();
  await waitFor("the ritual's time to pass", () => Date.now() > at.getTime() + 1_000, 75_000);
  d = await inst.start();
  const view = await waitFor("the missed occurrence to be a due run", async () => {
    const v = await d.api<View>("GET", "/rituals");
    return v.body.due.find((r) => r.ritualId === made.body.ritual.id);
  });
  runId = view.id;
}, 120_000);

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
