import { afterAll, describe, expect, test } from "bun:test";
import { closeBrowser } from "../harness.js";
import { driveInTest } from "../verify/drive-in-test.js";
import { f13VoiceOff, f15VoiceGoodbye, f16ModelChange } from "../verify/flows-overlay.js";

const T = 120_000;

afterAll(async () => {
  await closeBrowser();
});

describe("F13 voice is off", () => {
  test("the mic is burgundy; the voice hotkey and a click turn nothing on; no other setting turns voice on", async () => {
    expect((await driveInTest("F13", f13VoiceOff)).failures).toEqual([]);
  }, T);
});

describe("F15 a goodbye by voice", () => {
  test("the brain ends the spoken conversation: the goodbye is spoken, then the voice window is hidden", async () => {
    expect((await driveInTest("F15", f15VoiceGoodbye)).failures).toEqual([]);
  }, T);
});

describe("F16 the model changed in Settings", () => {
  test("the next typed turn is answered by the new brain model, with no restart", async () => {
    expect((await driveInTest("F16", f16ModelChange)).failures).toEqual([]);
  }, T);
});
