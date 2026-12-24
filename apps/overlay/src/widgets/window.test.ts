import { afterEach, expect, test } from "bun:test";
import type { Monitor } from "@tauri-apps/api/window";
import { EV_WIDGET_MOVED } from "./events.js";
import { createWidgetWindow } from "./window.js";

interface Args { event?: string; handler?: number; value?: unknown }
interface Internals { invoke(cmd: string, args?: Args): Promise<unknown>; transformCallback(cb: (e: unknown) => void): number }
const g = (globalThis as unknown as { window: { __TAURI_INTERNALS__?: Internals } }).window;
afterEach(() => { delete g.__TAURI_INTERNALS__; });

const monitor = (x: number): Monitor => ({
  name: `at-${x}`, scaleFactor: 1, position: { x, y: 0 }, size: { width: 1440, height: 900 },
  workArea: { position: { x, y: 25 }, size: { width: 1440, height: 875 } },
} as unknown as Monitor);
const LEFT = monitor(0);
const RIGHT = monitor(1440);

function shell() {
  const callbacks: ((e: unknown) => void)[] = [];
  const heard = new Map<string, number>();
  const places: { x: number; y: number }[] = [];
  g.__TAURI_INTERNALS__ = {
    transformCallback: (cb) => callbacks.push(cb) - 1,
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case "plugin:event|listen": heard.set(args.event!, args.handler!); return 1;
        case "plugin:window|get_all_windows": return ["main", "widget"];
        case "plugin:webview|get_all_webviews": return [{ windowLabel: "main", label: "main" }, { windowLabel: "widget", label: "widget" }];
        case "plugin:window|cursor_position": return { x: 700, y: 400 };
        case "plugin:window|primary_monitor": return LEFT;
        case "plugin:window|available_monitors": return [LEFT, RIGHT];
        case "plugin:window|set_position": places.push((JSON.parse(JSON.stringify(args.value)) as { Logical: { x: number; y: number } }).Logical); return null;
        default: return null;
      }
    },
  };
  return { places, deliver: (event: string) => callbacks[heard.get(event)!]!({ event, id: 1, payload: null }) };
}

test("a card follows the orb that is out, until the person moves the card; the next card starts over", async () => {
  const s = shell();
  let top = 300;
  const orb = { isOut: true, monitor: async () => RIGHT, widgetTop: async () => top };
  const w = createWidgetWindow({ quick: () => orb, onHide: () => {}, held: () => false });
  await w.show();
  top = 340;
  await w.show();
  const x = 1440 + 1440 - 360 - 12;
  expect(s.places).toEqual([{ x, y: 300 }, { x, y: 340 }]);

  s.deliver(EV_WIDGET_MOVED);
  top = 400;
  await w.show();
  expect(s.places).toHaveLength(2);

  await w.hide();
  await w.show();
  expect(s.places.at(-1)).toEqual({ x, y: 400 });
});
