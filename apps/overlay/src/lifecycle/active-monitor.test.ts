import { afterEach, expect, test } from "bun:test";
import { activeMonitor } from "./active-monitor.js";

type Internals = { invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> };
// @tauri-apps/api reaches the shell through window.__TAURI_INTERNALS__ (the test DOM's window).
const g = (globalThis as unknown as { window: { __TAURI_INTERNALS__?: Internals } }).window;
afterEach(() => { delete g.__TAURI_INTERNALS__; });

const mon = (name: string, x: number) => ({
  name, scaleFactor: 2, position: { x, y: 0 }, size: { width: 3000, height: 2000 },
  workArea: { position: { x, y: 50 }, size: { width: 3000, height: 1900 } },
});

function shell(answers: Record<string, unknown>): string[] {
  const calls: string[] = [];
  g.__TAURI_INTERNALS__ = {
    invoke: (cmd, args) => {
      calls.push(args && "x" in args ? `${cmd}(${String(args["x"])},${String(args["y"])})` : cmd);
      const a = answers[cmd];
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a ?? null);
    },
  };
  return calls;
}

// Live test 2026-12-10: windows opened only on the main monitor.
test("the monitor under the pointer wins over the window's own monitor", async () => {
  const calls = shell({
    "plugin:window|cursor_position": { x: 4000, y: 300 },
    "plugin:window|monitor_from_point": mon("second", 3000),
    "plugin:window|current_monitor": mon("main", 0),
  });
  expect((await activeMonitor())?.name).toBe("second");
  expect(calls).toContain("plugin:window|monitor_from_point(4000,300)");
});

test("no pointer monitor: the window's own monitor; nothing at all: null", async () => {
  shell({ "plugin:window|cursor_position": new Error("no"), "plugin:window|current_monitor": mon("main", 0) });
  expect((await activeMonitor())?.name).toBe("main");
  shell({ "plugin:window|cursor_position": { x: 1, y: 1 }, "plugin:window|current_monitor": new Error("no") });
  expect(await activeMonitor()).toBeNull();
});
