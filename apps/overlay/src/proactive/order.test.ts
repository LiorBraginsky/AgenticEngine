import { expect, test } from "bun:test";
import { createEventQueue, teardownEffects } from "./order.js";

test("events of one item reach the daemon in order, even when the first post is slower", async () => {
  const sent: string[] = [];
  const release: (() => void)[] = [];
  const post = (id: string, ev: string): Promise<string> =>
    new Promise((resolve) => {
      const done = (): void => { sent.push(`${id}:${ev}`); resolve("ok"); };
      if (ev === "shown") release.push(done); // the first post hangs until released
      else done();
    });
  const q = createEventQueue(post, "failed");
  const shown = q("a", "shown");
  const withdrawn = q("a", "withdrawn");
  const other = q("b", "dismissed"); // another item does not wait
  await other;
  expect(sent).toEqual(["b:dismissed"]);
  release[0]!();
  await Promise.all([shown, withdrawn]);
  expect(sent).toEqual(["b:dismissed", "a:shown", "a:withdrawn"]);
});

test("a failed post resolves with the failure value and does not block the next one", async () => {
  let n = 0;
  const q = createEventQueue(async (_id: string, ev: string) => {
    if (n++ === 0) throw new Error("down");
    return ev;
  }, "failed");
  expect(await q("a", "shown")).toBe("failed");
  expect(await q("a", "say")).toBe("say");
});

test("teardown: a user close does nothing more; a turn drawing over withdraws and requeues; a running action withdraws only", () => {
  expect(teardownEffects({ closingByUser: true, actionRunning: false })).toEqual({ withdraw: false, requeue: false });
  expect(teardownEffects({ closingByUser: false, actionRunning: false })).toEqual({ withdraw: true, requeue: true });
  expect(teardownEffects({ closingByUser: false, actionRunning: true })).toEqual({ withdraw: true, requeue: false });
});
