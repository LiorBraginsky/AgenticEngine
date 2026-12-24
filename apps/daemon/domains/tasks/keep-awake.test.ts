import { expect, test } from "bun:test";
import { startProcess } from "@agentic/kernel";
import { KeepAwake, quiet, type AwakeProcess } from "./keep-awake.js";

function setup(over: { platform?: NodeJS.Platform; wanted?: boolean } = {}) {
  const t = { wanted: over.wanted ?? true, argv: [] as string[][], alive: 0, end: (): void => {} };
  const start = (argv: string[]): AwakeProcess => {
    t.argv.push(argv);
    t.alive += 1;
    const { promise, resolve } = Promise.withResolvers<void>();
    t.end = () => { t.alive -= 1; resolve(); };
    return { exited: promise, kill: t.end };
  };
  return { t, awake: new KeepAwake({ wanted: () => t.wanted, platform: over.platform ?? "darwin", start }) };
}

test("the Mac is kept awake exactly while tasks work, on power only, and never longer than Engine lives", () => {
  const { t, awake } = setup();
  expect(t.alive).toBe(0);
  awake.tasksWork(true);
  awake.tasksWork(true);
  expect(t.argv).toStrictEqual([["/usr/bin/caffeinate", "-s", "-w", String(process.pid)]]);
  awake.tasksWork(false);
  awake.tasksWork(false);
  expect(t.alive).toBe(0);
  awake.tasksWork(true);
  expect(t.alive).toBe(1);
});

test("switched off it starts nothing; switching it applies to a task that is already working", () => {
  const { t, awake } = setup({ wanted: false });
  awake.tasksWork(true);
  expect(t.argv).toStrictEqual([]);
  t.wanted = true;
  awake.settingsChanged();
  expect(t.alive).toBe(1);
  t.wanted = false;
  awake.settingsChanged();
  expect(t.alive).toBe(0);
});

test("a process that ended by itself is started again only at the next change", async () => {
  const { t, awake } = setup();
  awake.tasksWork(true);
  t.end();
  await Promise.resolve();
  await Promise.resolve();
  expect(t.argv).toHaveLength(1);
  awake.settingsChanged();
  expect([t.argv.length, t.alive]).toStrictEqual([2, 1]);
});

test("off a Mac it starts nothing, and a start that fails does not disturb the tasks", () => {
  const { t, awake } = setup({ platform: "linux" });
  awake.tasksWork(true);
  expect(t.argv).toStrictEqual([]);
  const broken = new KeepAwake({ wanted: () => true, platform: "darwin", start: () => { throw new Error("no such file"); } });
  expect(() => broken.tasksWork(true)).not.toThrow();
});

test("the real process is gone after the work ends", async () => {
  let child: AwakeProcess | undefined;
  const awake = new KeepAwake({ wanted: () => true, platform: "darwin", start: () => (child = startProcess(["sleep", "30"], { stdout: "ignore", stderr: "ignore" })) });
  awake.tasksWork(true);
  awake.tasksWork(false);
  await child?.exited;
  expect(child).toBeDefined();
});

test("the late end of an old process does not make Engine forget the new one", async () => {
  const ends: (() => void)[] = [];
  let killed = 0;
  const awake = new KeepAwake({ wanted: () => true, platform: "darwin", start: () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    ends.push(resolve);
    return { exited: promise, kill: () => { killed += 1; } };
  } });
  awake.tasksWork(true);
  awake.tasksWork(false);
  awake.tasksWork(true);
  ends[0]?.();
  await Promise.resolve();
  await Promise.resolve();
  awake.settingsChanged();
  expect(ends).toHaveLength(2);
  awake.tasksWork(false);
  expect(killed).toBe(2);
});

test("the process it starts by itself is the one asked for, and it ends when released", async () => {
  const child = quiet(["sleep", "30"]);
  child.kill();
  expect(await child.exited).toBe(143);
});
