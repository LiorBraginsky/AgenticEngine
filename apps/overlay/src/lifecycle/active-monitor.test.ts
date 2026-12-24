import { afterEach, expect, test } from "bun:test";
import { activeMonitor, monitorAtCursor, pointerYReader } from "./active-monitor.js";

type Internals = { invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> };
const g = (globalThis as unknown as { window: { __TAURI_INTERNALS__?: Internals } }).window;
afterEach(() => { delete g.__TAURI_INTERNALS__; });

const MAC = { name: "mac", scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 3456, height: 2234 }, workArea: { position: { x: 0, y: 74 }, size: { width: 3456, height: 2160 } } };
const EXT = { name: "ext", scaleFactor: 1, position: { x: 1728, y: 0 }, size: { width: 2560, height: 1440 }, workArea: { position: { x: 1728, y: 25 }, size: { width: 2560, height: 1415 } } };

test("the cursor is matched in points: tao reports it × the primary monitor's scale", () => {
  expect(monitorAtCursor({ x: 5000, y: 1200 }, 2, [MAC, EXT])?.name).toBe("ext");
  expect(monitorAtCursor({ x: 2000, y: 800 }, 2, [MAC, EXT])?.name).toBe("mac");
  expect(monitorAtCursor({ x: 99999, y: 0 }, 2, [MAC, EXT])).toBeUndefined();
});

function shell(answers: Record<string, unknown>): void {
  g.__TAURI_INTERNALS__ = {
    invoke: (cmd) => {
      const a = answers[cmd];
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a ?? null);
    },
  };
}

test("the monitor under the pointer wins over the window's own monitor", async () => {
  shell({
    "plugin:window|cursor_position": { x: 5000, y: 1200 },
    "plugin:window|primary_monitor": MAC,
    "plugin:window|available_monitors": [MAC, EXT],
    "plugin:window|current_monitor": MAC,
  });
  expect((await activeMonitor())?.name).toBe("ext");
});

test("no pointer monitor: the window's own monitor; nothing at all: null", async () => {
  shell({ "plugin:window|cursor_position": new Error("no"), "plugin:window|current_monitor": MAC });
  expect((await activeMonitor())?.name).toBe("mac");
  shell({ "plugin:window|cursor_position": { x: 1, y: 1 }, "plugin:window|available_monitors": [], "plugin:window|current_monitor": new Error("no") });
  expect(await activeMonitor()).toBeNull();
});

test("the pointer's height is in points on every monitor; no shell: null", async () => {
  shell({ "plugin:window|cursor_position": { x: 5000, y: 1200 }, "plugin:window|primary_monitor": MAC });
  expect(await pointerYReader()()).toBe(600);
  shell({ "plugin:window|cursor_position": new Error("no"), "plugin:window|primary_monitor": MAC });
  expect(await pointerYReader()()).toBeNull();
});
