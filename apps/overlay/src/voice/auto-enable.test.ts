import { expect, test } from "bun:test";
import { createVoiceAutoEnable, VOICE_DISABLED } from "./auto-enable.js";

function setup(enable: () => Promise<boolean>) {
  const calls: string[] = [];
  const auto = createVoiceAutoEnable({
    enable: () => { calls.push("enable"); return enable(); },
    restart: () => calls.push("restart"),
    failed: () => calls.push("failed"),
  });
  return { auto, calls };
}
/** Lets the enable promise's continuation run. */
const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

test("voice off when the user starts it: turned on, then the session starts again", async () => {
  const { auto, calls } = setup(() => Promise.resolve(true));
  expect(auto.armed).toBe(false);
  auto.userStarted();
  expect(auto.armed).toBe(true);
  expect(auto.sessionFailed(VOICE_DISABLED)).toBe(true);
  expect(auto.armed).toBe(false);
  expect(auto.pending).toBe(true);
  await settle();
  expect(calls).toEqual(["enable", "restart"]);
  expect(auto.pending).toBe(false);
});

test("only once per start: a second voice_disabled is shown as the error", async () => {
  const { auto, calls } = setup(() => Promise.resolve(true));
  auto.userStarted();
  expect(auto.sessionFailed(VOICE_DISABLED)).toBe(true);
  await settle();
  expect(auto.sessionFailed(VOICE_DISABLED)).toBe(false);
  expect(calls).toEqual(["enable", "restart"]);
  // The next start the user asks for may try again.
  auto.userStarted();
  expect(auto.sessionFailed(VOICE_DISABLED)).toBe(true);
});

test("other errors, and an error nobody started, are not touched", () => {
  const { auto, calls } = setup(() => Promise.resolve(true));
  expect(auto.sessionFailed(VOICE_DISABLED)).toBe(false);
  auto.userStarted();
  expect(auto.sessionFailed("Voice connection lost")).toBe(false);
  expect(auto.sessionFailed(undefined)).toBe(false);
  expect(calls).toEqual([]);
});

test("the Engine refuses or is unreachable: failed, no restart", async () => {
  for (const enable of [() => Promise.resolve(false), () => Promise.reject(new Error("down"))]) {
    const { auto, calls } = setup(enable);
    auto.userStarted();
    expect(auto.sessionFailed(VOICE_DISABLED)).toBe(true);
    await settle();
    expect(calls).toEqual(["enable", "failed"]);
    expect(auto.pending).toBe(false);
  }
});

test("stopped while voice is being turned on: no session starts afterwards", async () => {
  let finish: (ok: boolean) => void = () => {};
  const { auto, calls } = setup(() => new Promise<boolean>((r) => { finish = r; }));
  auto.userStarted();
  auto.sessionFailed(VOICE_DISABLED);
  auto.cancel();
  expect(auto.pending).toBe(false);
  finish(true);
  await settle();
  expect(calls).toEqual(["enable"]);
});
