import { expect, test } from "bun:test";
import type { SettingsApiDeps } from "../settings/api.js";
import { createVoiceStartCheck, engineVoiceOn } from "./auto-enable.js";

function setup(voiceOn: () => Promise<boolean | undefined>) {
  const calls: string[] = [];
  const check = createVoiceStartCheck({
    voiceOn: () => { calls.push("voiceOn"); return voiceOn(); },
    connect: () => calls.push("connect"),
    off: () => calls.push("off"),
  });
  return { check, calls };
}
/** Lets the voiceOn promise's continuation run. */
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

test("voice off: a start says so and connects nothing", async () => {
  const { check, calls } = setup(() => Promise.resolve(false));
  check.userStarted();
  expect(check.pending).toBe(true);
  await settle();
  expect(calls).toEqual(["voiceOn", "off"]);
  expect(check.pending).toBe(false);
});

test("voice on: nothing connects until the Engine has said so, then one session connects", async () => {
  let finish: (on: boolean) => void = () => {};
  const { check, calls } = setup(() => new Promise<boolean>((r) => { finish = r; }));
  expect(check.pending).toBe(false);
  check.userStarted();
  expect(check.pending).toBe(true);
  expect(calls).toEqual(["voiceOn"]);
  finish(true);
  await settle();
  expect(calls).toEqual(["voiceOn", "connect"]);
  expect(check.pending).toBe(false);
});

test("every start asks again: voice may have been switched in Settings since", async () => {
  let on = true;
  const { check, calls } = setup(() => Promise.resolve(on));
  check.userStarted();
  await settle();
  on = false;
  check.userStarted();
  await settle();
  expect(calls).toEqual(["voiceOn", "connect", "voiceOn", "off"]);
});

test("the Engine could not say: the session connects and reports its own error (not \"voice is off\")", async () => {
  for (const voiceOn of [() => Promise.resolve(undefined), () => Promise.reject(new Error("down"))]) {
    const { check, calls } = setup(voiceOn);
    check.userStarted();
    await settle();
    expect(calls).toEqual(["voiceOn", "connect"]);
  }
});

test("stopped while the start is checked: nothing happens afterwards", async () => {
  let finish: (on: boolean) => void = () => {};
  const { check, calls } = setup(() => new Promise<boolean>((r) => { finish = r; }));
  check.userStarted();
  check.cancel();
  expect(check.pending).toBe(false);
  finish(true);
  await settle();
  expect(calls).toEqual(["voiceOn"]);
});

test("started again while the first check runs: only the newest start acts, once", async () => {
  const finishers: ((on: boolean) => void)[] = [];
  const { check, calls } = setup(() => new Promise<boolean>((r) => { finishers.push(r); }));
  check.userStarted();
  check.cancel();
  check.userStarted();
  finishers[0]!(true);
  await settle();
  expect(calls).toEqual(["voiceOn", "voiceOn"]);
  finishers[1]!(true);
  await settle();
  expect(calls).toEqual(["voiceOn", "voiceOn", "connect"]);
});

test("engineVoiceOn reads what the /voice gate uses (GET /settings/turns) and never writes; an Engine that cannot answer is unknown", async () => {
  const calls: string[] = [];
  const api = (enabled: boolean | "down" | "garbled"): SettingsApiDeps => ({
    baseUrl: "http://engine",
    token: "t",
    fetchFn: (u, init) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(u).pathname}`);
      if (enabled === "down") return Promise.reject(new Error("down"));
      const body = enabled === "garbled" ? { voice: "on" } : { whoAnswers: null, voice: { enabled, stt: "s", tts: {} }, recentTurns: [] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    },
  });
  expect(await engineVoiceOn(api(false))).toBe(false);
  expect(await engineVoiceOn(api(true))).toBe(true);
  expect(await engineVoiceOn(api("down"))).toBeUndefined();
  expect(await engineVoiceOn(api("garbled"))).toBeUndefined();
  expect(calls).toEqual(Array(4).fill("GET /settings/turns"));
});
