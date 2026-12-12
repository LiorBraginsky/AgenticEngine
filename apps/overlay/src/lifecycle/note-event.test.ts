import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOTE_EVENTS, noteEvent, notingCapture } from "./note-event.js";

test("the webview's event names are exactly the ones the shell accepts", () => {
  // Producer → consumer: the shell (sidecar.rs note_event) refuses any name not in its list.
  const rust = readFileSync(join(import.meta.dir, "../../src-tauri/src/sidecar.rs"), "utf8");
  const list = /pub const EVENT_NAMES: \[&str; (\d+)\] = \[([^\]]*)\];/.exec(rust);
  expect(list).not.toBeNull();
  const names = [...(list?.[2] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  expect(names).toEqual([...NOTE_EVENTS]);
  expect(Number(list?.[1])).toBe(NOTE_EVENTS.length);
});

test("noteEvent sends only the name and never throws", async () => {
  const calls: unknown[] = [];
  noteEvent((cmd, args) => { calls.push([cmd, args]); return Promise.resolve(); }, "mic-opened");
  expect(calls).toEqual([["note_event", { name: "mic-opened" }]]);
  noteEvent(() => Promise.reject(new Error("older shell")), "mic-opened");
  noteEvent(() => { throw new Error("no shell"); }, "mic-opened");
  await Promise.resolve();
});

test("notingCapture notes whether the microphone opened and passes the outcome on", async () => {
  const notes: string[] = [];
  let stopped = 0;
  const ok = notingCapture({ start: () => Promise.resolve(), stop: () => { stopped += 1; } }, (n) => notes.push(n));
  await ok.start(() => {});
  ok.stop();
  expect(stopped).toBe(1);
  const denied = notingCapture({ start: () => Promise.reject(new Error("NotAllowedError")), stop: () => {} }, (n) => notes.push(n));
  await expect(denied.start(() => {})).rejects.toThrow("NotAllowedError");
  expect(notes).toEqual(["mic-opened", "mic-unavailable"]);
});
