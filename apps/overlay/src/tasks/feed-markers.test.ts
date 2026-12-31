import { expect, test } from "bun:test";
import type { TaskRow } from "@agentic/contracts";
import type { TaskLoad, TasksLoad } from "./api.js";
import { taskMarkers } from "./feed-markers.js";
import { asking, idOf, NOW, task } from "./fixtures.test-util.js";

const noFile = (): Promise<TaskLoad> => Promise.resolve({ kind: "gone" });

function setup(...rows: TaskRow[]) {
  let answer: TasksLoad = { kind: "ok", reply: { mode: "auto", tasks: rows } };
  const opened: string[] = [];
  const markers = taskMarkers({ load: () => Promise.resolve(answer), view: noFile, openFile: () => Promise.resolve(true) }, (id) => opened.push(id));
  return { markers, opened, set: (next: TasksLoad) => { answer = next; } };
}

test("every task has one row: news stands where it came, a task at work or stopped where it was started", async () => {
  const started = task(1).createdAt;
  const { markers, opened } = setup(
    task(1, { status: "done", resultLine: "Bear is the cheapest.", endedAt: NOW }),
    task(2, { status: "failed", reason: "credit", endedAt: NOW - 1 }),
    asking(3),
    task(4, { doing: { tool: "read_page", target: "reviews" } }),
    task(5, { status: "stopped", endedAt: NOW, cost: { usd: 0, unknownCalls: 0 } }),
    task(6, { status: "done", endedAt: NOW }),
  );
  expect(await markers.refresh()).toBe(true);
  expect(markers.list().map((m) => [m.key, m.at, m.task?.status, m.task?.line])).toEqual([
    [`task-${idOf(1)}`, NOW, "done", "Ready"],
    [`task-${idOf(2)}`, NOW - 1, "failed", "Didn't finish: your account needs credit"],
    [`task-${idOf(3)}`, asking(3).updatedAt, "waiting", "Needs your answer: Save a file to Documents?"],
    [`task-${idOf(4)}`, started, "working", "Reading reviews · about $0.14 so far"],
    [`task-${idOf(5)}`, started, "stopped", "Stopped"],
    [`task-${idOf(6)}`, NOW, "done", "Ready"],
  ]);
  expect(markers.list()[0]!.text).toBe("Compare three note apps");
  markers.list()[2]!.task!.open();
  expect(opened).toEqual([idOf(3)]);
});

test("an answered question goes back to work; a daemon out of reach changes nothing; tasks turned off leave nothing", async () => {
  const { markers, set } = setup(asking(1));
  await markers.refresh();
  expect(await markers.refresh()).toBe(false);
  set({ kind: "unreachable" });
  expect(await markers.refresh()).toBe(false);
  expect(markers.list()).toHaveLength(1);
  set({ kind: "ok", reply: { mode: "auto", tasks: [task(1)] } });
  expect(await markers.refresh()).toBe(true);
  expect(markers.list().map((m) => m.task?.status)).toEqual(["working"]);
  set({ kind: "off" });
  expect(await markers.refresh()).toBe(true);
  expect(markers.list()).toEqual([]);
});

test("a slow older reply does not bring back an answered question", async () => {
  const replies = [Promise.withResolvers<TasksLoad>(), Promise.withResolvers<TasksLoad>()];
  let n = 0;
  const markers = taskMarkers({ load: () => replies[n++]!.promise, view: noFile, openFile: () => Promise.resolve(true) }, () => {});
  const both = [markers.refresh(), markers.refresh()];
  replies[1]!.resolve({ kind: "ok", reply: { mode: "auto", tasks: [task(1, { status: "done", endedAt: NOW })] } });
  replies[0]!.resolve({ kind: "ok", reply: { mode: "auto", tasks: [asking(1)] } });
  expect(await Promise.all(both)).toEqual([false, true]);
  expect(markers.list().map((m) => m.task?.line)).toEqual(["Ready"]);
});

test("a finished task that wrote a file offers it, and is asked about once", async () => {
  const asked: string[] = [];
  const files: string[] = [];
  const rows = [task(1, { status: "done", endedAt: NOW }), task(2, { status: "done", endedAt: NOW - 1 }), task(3)];
  const markers = taskMarkers({
    load: () => Promise.resolve({ kind: "ok", reply: { mode: "auto", tasks: rows } }),
    view: (id) => {
      asked.push(id);
      return Promise.resolve({ kind: "ok", reply: { task: rows[0]!, result: null, steps: [], ...(id === idOf(1) ? { file: { name: "notes.md", opens: true } } : {}) } });
    },
    openFile: (id) => (files.push(id), Promise.resolve(true)),
  }, () => {});
  await markers.refresh();
  await markers.refresh();
  expect(asked).toEqual([idOf(1), idOf(2)]);
  expect(markers.list().map((m) => m.task?.file?.name)).toStrictEqual(["notes.md", undefined, undefined]);
  expect(await markers.list()[0]!.task!.file!.open()).toBe(true);
  expect(files).toEqual([idOf(1)]);
});

test("a task that the person did not allow to finish is news, but not a ready one", async () => {
  const { markers } = setup(task(1, { status: "done", notAllowed: true, endedAt: NOW }));
  await markers.refresh();
  expect(markers.list().map((m) => [m.task?.status, m.task?.look, m.task?.line])).toEqual([["done", "denied", "Not allowed"]]);
});
