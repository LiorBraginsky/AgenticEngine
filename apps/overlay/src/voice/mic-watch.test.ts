import { expect, test } from "bun:test";
import { MicWatch } from "./mic-watch.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function setup(first: string) {
  let mic = first;
  const devices = Object.assign(new EventTarget(), {
    enumerateDevices: () => Promise.resolve([{ kind: "audiooutput", deviceId: "speakers" }, { kind: "audioinput", deviceId: mic }, { kind: "audioinput", deviceId: "other" }]),
  });
  const track = Object.assign(new EventTarget(), { readyState: "live" });
  let told = 0;
  const watch = new MicWatch(devices, () => { told += 1; });
  await settle();
  const change = async (id: string): Promise<void> => {
    mic = id;
    devices.dispatchEvent(new Event("devicechange"));
    await settle();
  };
  return { track, watch, change, told: () => told, silently: (id: string) => { mic = id; } };
}

test("another default microphone is told once; a change that keeps the microphone is not", async () => {
  const t = await setup("headphones");
  t.watch.opened(t.track);
  await t.change("headphones");
  expect(t.told()).toBe(0);
  await t.change("built-in");
  await t.change("headphones");
  expect(t.told()).toBe(1);
});

test("a change while the microphone is still opening is not missed", async () => {
  const t = await setup("built-in");
  t.silently("headphones");
  t.watch.opened(t.track);
  await settle();
  expect(t.told()).toBe(1);
});

test("a microphone that goes away is told, also when it was gone before it was followed", async () => {
  const gone = await setup("headphones");
  gone.watch.opened(gone.track);
  gone.track.dispatchEvent(new Event("ended"));
  expect(gone.told()).toBe(1);
  const early = await setup("headphones");
  early.track.readyState = "ended";
  early.watch.opened(early.track);
  expect(early.told()).toBe(1);
});

test("after stop nothing is told", async () => {
  const t = await setup("headphones");
  t.watch.opened(t.track);
  t.watch.stop();
  t.track.dispatchEvent(new Event("ended"));
  await t.change("built-in");
  expect(t.told()).toBe(0);
});

test("learning which microphone it is, once access is allowed, is not a change", async () => {
  const t = await setup("");
  t.silently("built-in");
  t.watch.opened(t.track);
  await t.change("built-in");
  expect(t.told()).toBe(0);
  await t.change("headphones");
  expect(t.told()).toBe(1);
});
