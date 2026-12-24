import { afterEach, expect, test } from "bun:test";
import { markGroup, startProcessGroup, stopMarkedGroup, type ProcessGroup } from "./process.js";

const BUN = process.execPath;
const IDLE = "setInterval(() => {}, 1000)";
const STUBBORN = `process.on("SIGTERM", () => {}); ${IDLE}`;
const groups: ProcessGroup[] = [];
afterEach(async () => {
  for (const g of groups.splice(0)) {
    await g.stop(0);
    await g.process.exited;
  }
});

function leaderWithChild(child: string, then: string): ProcessGroup<"pipe", "pipe", "ignore"> {
  const ready = `${child}; process.stdout.write(process.pid + "\\n")`;
  const leader = `Bun.spawn([process.execPath, "-e", ${JSON.stringify(ready)}], { stdin: "ignore", stdout: "inherit", stderr: "ignore" }); ${then}`;
  const group = startProcessGroup([BUN, "-e", leader], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  groups.push(group);
  return group;
}

async function firstPid(group: ProcessGroup<"pipe", "pipe", "ignore">): Promise<number> {
  const reader = group.process.stdout.getReader();
  let text = "";
  while (!text.endsWith("\n")) {
    const { done, value } = await reader.read();
    if (done) throw new Error("the child never reported its pid");
    text += new TextDecoder().decode(value);
  }
  return Number(text);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function untilDead(pid: number): Promise<void> {
  const end = Date.now() + 10_000;
  while (isAlive(pid)) {
    if (Date.now() > end) throw new Error(`process ${pid} is still alive`);
    await Bun.sleep(20);
  }
}

test("stop ends the process and the process it started", async () => {
  const group = leaderWithChild(IDLE, IDLE);
  const grandchild = await firstPid(group);
  expect(isAlive(grandchild)).toBe(true);
  expect(await group.stop()).toBe(true);
  await untilDead(grandchild);
  expect(await group.process.exited).not.toBe(0);
}, 20_000);

test("a grandchild that ignores SIGTERM is killed after the grace time", async () => {
  const group = leaderWithChild(STUBBORN, IDLE);
  const grandchild = await firstPid(group);
  expect(await group.stop(100)).toBe(true);
  await untilDead(grandchild);
}, 20_000);

test("a child left behind by a process that ended by itself is stopped too", async () => {
  const group = leaderWithChild(IDLE, "process.stdin.once('data', () => process.exit(0))");
  const grandchild = await firstPid(group);
  group.process.stdin.write("done\n");
  await group.process.stdin.flush();
  expect(await group.process.exited).toBe(0);
  await untilDead(grandchild);
}, 20_000);

test("a process that ended keeps its output and exit code, and stop is safe to repeat", async () => {
  const group = startProcessGroup([BUN, "-e", "process.stdout.write('hi'); process.exit(3)"], { stdout: "pipe", stderr: "ignore" });
  groups.push(group);
  expect(await new Response(group.process.stdout).text()).toBe("hi");
  expect(await group.process.exited).toBe(3);
  expect(await group.stop()).toBe(true);
  expect(await group.stop()).toBe(true);
});

test("stop does not touch a process outside the group", async () => {
  const other = startProcessGroup([BUN, "-e", IDLE], { stdout: "ignore", stderr: "ignore" });
  const group = startProcessGroup([BUN, "-e", IDLE], { stdout: "ignore", stderr: "ignore" });
  groups.push(other, group);
  expect(await group.stop()).toBe(true);
  expect(isAlive(other.process.pid)).toBe(true);
});

test("a group is found again by its number and start time, and stopped with its children", async () => {
  const group = leaderWithChild(IDLE, IDLE);
  const child = await firstPid(group);
  const zone = process.env["TZ"];
  process.env["TZ"] = "Asia/Tokyo";
  const mark = await markGroup(group.process.pid);
  if (zone === undefined) delete process.env["TZ"];
  else process.env["TZ"] = zone;
  expect(mark?.leader).toBe(group.process.pid);
  expect(await stopMarkedGroup(mark!)).toBe(true);
  await untilDead(child);
  await group.process.exited;
  expect(await markGroup(group.process.pid)).toBeUndefined();
  expect(await stopMarkedGroup(mark!)).toBe(false);
});

test("another process with the same number is left alone", async () => {
  const group = leaderWithChild(IDLE, IDLE);
  const child = await firstPid(group);
  expect(await stopMarkedGroup({ leader: group.process.pid, startedAt: "Thu Jan  1 00:00:00 1970" })).toBe(false);
  for (const leader of [0, 1, -group.process.pid, 1.5, NaN]) expect(await stopMarkedGroup({ leader, startedAt: "" })).toBe(false);
  expect([isAlive(group.process.pid), isAlive(child)]).toEqual([true, true]);
});

test("a process that leads no group has no mark", async () => {
  const child = Bun.spawn([BUN, "-e", IDLE], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try {
    expect(await markGroup(child.pid)).toBeUndefined();
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
});
