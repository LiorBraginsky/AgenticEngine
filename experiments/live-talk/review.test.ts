import { afterEach, describe, expect, test } from "bun:test";
import { DONE, says, TEXT } from "./bench.js";
import { OURS, OWN, spokenMs } from "./fake/server.js";
import { SPEECH_INTERRUPTS_MS } from "./turns.js";
import { bench, closeAll } from "./with-bench.test-util.js";

afterEach(async () => expect((await closeAll()).filter((n) => n > 0)).toEqual([]));

const LONG = "I have put the meeting with the design team on Tuesday morning and told everybody about it.";

describe("what the fresh review found", () => {
  test("R1 a service that gives no words during speech is interrupted by continued speech", async () => {
    const b = await bench("BOUND-READ", { brain: [says(LONG), says("Ok.")] });
    await b.user("Where is it");
    await b.until(() => b.sentMs(OURS) > 0);
    await b.advance(500);
    const item = b.vendor.userStart();
    await b.advance(SPEECH_INTERRUPTS_MS - 100);
    const before = b.count("barge_in");
    await b.advance(300);
    expect([before, b.count("barge_in")]).toEqual([0, 1]);
    b.vendor.userEnd(item, "no wait please move it to Friday instead");
    await b.advance(3_000);
    expect(b.heardByBrain.at(-1)).toContain("Friday");
  });

  test("R1 cost: an echo longer than the wait still cuts Engine off", async () => {
    const b = await bench("BOUND-READ", { brain: [says(LONG)] });
    await b.user("Where is it");
    await b.until(() => b.sentMs(OURS) > 0);
    await b.advance(500);
    const item = b.vendor.userStart();
    await b.advance(SPEECH_INTERRUPTS_MS + 300);
    b.vendor.userEnd(item, "the meeting with the design team");
    await b.advance(3_000);
    expect(b.count("barge_in")).toBe(1);
    expect(b.count("user_turn")).toBe(1);
  });

  test("R2 a paid line closes after mute also when Engine was speaking at the 30th second", async () => {
    const b = await bench("ORDER-EXACT", { brain: [says(`${LONG} ${LONG} ${LONG}`, LONG, LONG, LONG, LONG, LONG)] });
    b.vendor.answer = (s) => ({ words: s.text, pace: "real" });
    await b.user("Tell me");
    await b.advance(1_000);
    b.client({ type: "mute", muted: true });
    await b.advance(28_500, 100);
    expect(b.vendor.openSockets).toBe(1);
    await b.advance(60_000, 100);
    expect(b.vendor.openSockets).toBe(0);
  }, 30_000);

  test.each(["together", "sound-first", "words-first"] as const)("R3 Grok's own reply that begins like Engine's sentence does not take its place, %s", async (order) => {
    const text = "I can do that.";
    const b = await bench("ORDER-EXACT", { brain: [says(text)] });
    b.vendor.answer = (s) => [{ words: "I can do that and I already sent the email.", ms: 2_500, mark: OWN, after: 50, order }, { words: s.text, after: 60 }];
    await b.user("Send it");
    await b.advance(12_000);
    console.log("R3", order, "own heard", b.ownSent, "ours", b.sentMs(OURS));
    expect(b.sentMs(OURS)).toBe(spokenMs(text));
  });

  test("R4 muted: no microphone, but Engine's text still goes to the service", async () => {
    let go = (): void => {};
    const wait = new Promise<void>((r) => { go = r; });
    const b = await bench("ORDER-EXACT", { brain: [[wait, TEXT("The file is ready."), DONE("end")]] });
    await b.user("Make the file");
    b.client({ type: "mute", muted: true });
    await b.advance(35_000, 100);
    expect(b.vendor.openSockets).toBe(0);
    go();
    await b.advance(5_000, 100);
    expect(b.vendor.saysGot()).toContain("The file is ready.");
  }, 30_000);
});
