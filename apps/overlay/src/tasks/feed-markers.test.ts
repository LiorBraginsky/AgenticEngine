import { expect, test } from "bun:test";
import type { TaskRow } from "@agentic/contracts";
import type { TasksLoad } from "./api.js";
import { taskMarkers } from "./feed-markers.js";
import { asking, idOf, NOW, task } from "./fixtures.test-util.js";

function setup(...rows: TaskRow[]) {
  let answer: TasksLoad = { kind: "ok", reply: { mode: "auto", tasks: rows } };
  const opened: string[] = [];
  const markers = taskMarkers({ load: () => Promise.resolve(answer) }, (id) => opened.push(id));
  return { markers, opened, set: (next: TasksLoad) => { answer = next; } };
}

test("a result, a failure and a question are told; a task that works or was stopped is not", async () => {
  const { markers, opened } = setup(
    task(1, { status: "done", resultLine: "Bear is the cheapest.", endedAt: NOW }),
    task(2, { status: "failed", reason: "credit", endedAt: NOW - 1 }),
    asking(3),
    task(4),
    task(5, { status: "stopped", endedAt: NOW }),
    task(6, { status: "done", endedAt: NOW }),
  );
  expect(await markers.refresh()).toBe(true);
  expect(markers.list().map((m) => [m.key, m.at, m.text])).toEqual([
    [`task-${idOf(1)}`, NOW, "“Compare three note apps” is ready. Bear is the cheapest."],
    [`task-${idOf(2)}`, NOW - 1, "“Compare three note apps”: Didn't finish: your account needs credit."],
    [`task-${idOf(3)}`, asking(3).updatedAt, "“Compare three note apps” needs your answer: Save a file to Documents?"],
    [`task-${idOf(6)}`, NOW, "“Compare three note apps” is ready."],
  ]);
  markers.list()[2]!.open!.run();
  expect(opened).toEqual([idOf(3)]);
});

test("an answered question leaves; a daemon out of reach changes nothing; tasks turned off leave nothing", async () => {
  const { markers, set } = setup(asking(1));
  await markers.refresh();
  expect(await markers.refresh()).toBe(false);
  set({ kind: "unreachable" });
  expect(await markers.refresh()).toBe(false);
  expect(markers.list()).toHaveLength(1);
  set({ kind: "ok", reply: { mode: "auto", tasks: [task(1)] } });
  expect(await markers.refresh()).toBe(true);
  expect(markers.list()).toEqual([]);
  set({ kind: "ok", reply: { mode: "auto", tasks: [asking(1)] } });
  await markers.refresh();
  set({ kind: "off" });
  expect(await markers.refresh()).toBe(true);
  expect(markers.list()).toEqual([]);
});

test("a slow older reply does not bring back an answered question", async () => {
  const replies = [Promise.withResolvers<TasksLoad>(), Promise.withResolvers<TasksLoad>()];
  let n = 0;
  const markers = taskMarkers({ load: () => replies[n++]!.promise }, () => {});
  const both = [markers.refresh(), markers.refresh()];
  replies[1]!.resolve({ kind: "ok", reply: { mode: "auto", tasks: [task(1, { status: "done", endedAt: NOW })] } });
  replies[0]!.resolve({ kind: "ok", reply: { mode: "auto", tasks: [asking(1)] } });
  expect(await Promise.all(both)).toEqual([false, true]);
  expect(markers.list().map((m) => m.text)).toEqual(["“Compare three note apps” is ready."]);
});
