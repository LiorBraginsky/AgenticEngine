import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOTE_EVENTS, noteEvent, notingCapture } from "./note-event.js";

test("the webview's event names are exactly the ones the shell accepts", () => {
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

type Capture = Parameters<typeof notingCapture>[0];

test("notingCapture notes whether the microphone opened and passes the outcome on", async () => {
  const notes: string[] = [];
  let stopped = 0;
  const ok = notingCapture<Capture>({ start: () => Promise.resolve(), stop: () => { stopped += 1; } }, (n) => notes.push(n));
  await ok.start(() => {});
  ok.stop();
  expect(stopped).toBe(1);
  const denied = notingCapture<Capture>({ start: () => Promise.reject(new Error("NotAllowedError")), stop: () => {} }, (n) => notes.push(n));
  await expect(denied.start(() => {})).rejects.toThrow("NotAllowedError");
  expect(notes).toEqual(["mic-opened", "mic-unavailable"]);
});

test("notingCapture passes the news of another microphone on", async () => {
  let other: (() => void) | undefined;
  let told = 0;
  const cap = notingCapture<Capture>({ start: (_onFrame, onOtherMic) => { other = onOtherMic; return Promise.resolve(); }, stop: () => {} }, () => {});
  await cap.start(() => {}, () => { told += 1; });
  other?.();
  expect(told).toBe(1);
});
