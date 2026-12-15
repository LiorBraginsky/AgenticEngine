import { expect, test } from "bun:test";
import { createVoiceAutoEnable } from "./auto-enable.js";

function setup(ensureOn: () => Promise<boolean>) {
  const calls: string[] = [];
  const auto = createVoiceAutoEnable({
    ensureOn: () => { calls.push("ensureOn"); return ensureOn(); },
    connect: () => calls.push("connect"),
    failed: () => calls.push("failed"),
  });
  return { auto, calls };
}
/** Lets the ensureOn promise's continuation run. */
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

test("a start makes sure voice is on before it connects: nothing connects until the Engine has it on", async () => {
  let finish: (ok: boolean) => void = () => {};
  const { auto, calls } = setup(() => new Promise<boolean>((r) => { finish = r; }));
  expect(auto.pending).toBe(false);
  auto.userStarted();
  expect(auto.pending).toBe(true);
  expect(calls).toEqual(["ensureOn"]);
  finish(true);
  await settle();
  expect(calls).toEqual(["ensureOn", "connect"]);
  expect(auto.pending).toBe(false);
});

test("every start asks again: the Engine may have been switched off in Settings since", async () => {
  const { auto, calls } = setup(() => Promise.resolve(true));
  auto.userStarted();
  await settle();
  auto.userStarted();
  await settle();
  expect(calls).toEqual(["ensureOn", "connect", "ensureOn", "connect"]);
});

test("the Engine refuses or is unreachable: failed, nothing connects", async () => {
  for (const ensureOn of [() => Promise.resolve(false), () => Promise.reject(new Error("down"))]) {
    const { auto, calls } = setup(ensureOn);
    auto.userStarted();
    await settle();
    expect(calls).toEqual(["ensureOn", "failed"]);
    expect(auto.pending).toBe(false);
  }
});

test("stopped while voice is being turned on: no session starts afterwards", async () => {
  let finish: (ok: boolean) => void = () => {};
  const { auto, calls } = setup(() => new Promise<boolean>((r) => { finish = r; }));
  auto.userStarted();
  auto.cancel();
  expect(auto.pending).toBe(false);
  finish(true);
  await settle();
  expect(calls).toEqual(["ensureOn"]);
});

test("started again while the first check runs: only the newest start connects, once", async () => {
  const finishers: ((ok: boolean) => void)[] = [];
  const { auto, calls } = setup(() => new Promise<boolean>((r) => { finishers.push(r); }));
  auto.userStarted();
  auto.cancel();
  auto.userStarted();
  finishers[0]!(true);
  await settle();
  expect(calls).toEqual(["ensureOn", "ensureOn"]);
  finishers[1]!(true);
  await settle();
  expect(calls).toEqual(["ensureOn", "ensureOn", "connect"]);
});
