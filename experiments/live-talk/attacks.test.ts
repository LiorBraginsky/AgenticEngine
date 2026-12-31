import { afterEach, describe, expect, test } from "bun:test";
import { CALL, DONE, says, THREAD } from "./bench.js";
import { DIALECTS, ROWS, type Row } from "./fake/dialects.js";
import { FakeVendor, OURS, OWN, spokenMs } from "./fake/server.js";
import { CHANGED, longestMs } from "./gate.js";
import { see } from "./results.test-util.js";
import { ECHO_AS_WRITTEN, ECHO_CHANGED } from "./turns.js";
import { bench, closeAll } from "./with-bench.test-util.js";

const S1 = "I can do that.";
const S2 = "The meeting is at 3 pm on Friday.";
const WINDOWS = ["WINDOW-END", "WINDOW-NOEND"] as const;

afterEach(async () => {
  expect(await closeAll()).not.toContain(1);
});

describe("A1 the vendor's own answer begins just after Engine asked", () => {
  const race = async (row: Row, after: number, ownWaitMs?: number) => {
    const b = await bench(row, { brain: [says(S1)], ...(ownWaitMs === undefined ? {} : { limits: { ownWaitMs } }) });
    b.vendor.userSays("Send it to Anna and tell me");
    const phraseEnd = Date.now();
    b.vendor.own("Done, I sent it.", 2_000, { after });
    await b.advance(12_000);
    const asked = b.vendor.got.find((g) => g.what.kind === "say")?.at ?? Infinity;
    return { own: b.ownSent, ours: b.sentMs(OURS), wait: asked - phraseEnd, how: b.saidHow[0]?.how };
  };

  test.each(ROWS)("%s", async (row) => {
    const seen = await race(row, 50);
    see("A1", row, `own answer ${seen.own} of 2000 ms heard, Engine's ${seen.ours} of ${spokenMs(S1)} ms, ${seen.how}`);
    if (row === "BOUND-READ" || row === "ORDER-EXACT") expect(seen).toMatchObject({ own: 0, ours: spokenMs(S1) });
    else expect(seen.own).toBeGreaterThan(0);
  });

  test.each(WINDOWS)("%s: waiting for its answer closes the race as far as the wait goes", async (row) => {
    const none = await race(row, 100);
    const inside = await race(row, 100, 1_500);
    const beyond = await race(row, 1_700, 1_500);
    see("A1", row, `own answer 0.1 s after the phrase. No wait: ${none.own} ms heard. Waiting 1500 ms after the last word: ${inside.own} ms heard, first say ${inside.wait} ms after the phrase against ${none.wait}. Own answer at 1.7 s: ${beyond.own} ms heard`);
    expect(none.own).toBeGreaterThan(0);
    expect(inside).toMatchObject({ own: 0, ours: spokenMs(S1) });
    expect(beyond.own).toBeGreaterThan(0);
  });
});

test("A2 a cancel without a ref can hit Engine's own sentence", async () => {
  const seen: Record<string, number> = {};
  for (const [name, rules] of [["cancels", { ...CHANGED, cancelWhileSaying: true }], ["changed", CHANGED]] as const) {
    const b = await bench("ORDER-EXACT", { brain: [says("I have put the meeting on Tuesday morning.")], rules });
    b.vendor.answer = (say) => [{ words: "Sure.", ms: 300, mark: OWN, after: 50, pace: "burst" }, { words: say.text, after: 50, pace: "real" }];
    await b.user("Move the meeting please");
    await b.advance(15_000);
    seen[name] = b.sentMs(OURS);
  }
  const whole = spokenMs("I have put the meeting on Tuesday morning.");
  see("A2", "ORDER-EXACT", `Engine's sentence of ${whole} ms: ${seen["cancels"]} ms heard when a stray is cancelled during a say, ${seen["changed"]} ms when it is only dropped`);
  expect(seen["cancels"]).toBeLessThan(whole);
  expect(seen["changed"]).toBe(whole);
});

test("A3 a short true answer that repeats Engine's words", async () => {
  const turns: Record<string, number> = {};
  for (const [name, echo] of [["as written", ECHO_AS_WRITTEN], ["changed", ECHO_CHANGED]] as const) {
    const b = await bench("BOUND-READ", { brain: [says("Would you like tea or coffee?"), says(S1)], echo });
    await b.user("I am thirsty");
    await b.until(() => b.sentMs(OURS) > 0);
    await b.advance(spokenMs("Would you like tea or coffee?") - 200);
    b.vendor.userSays("coffee");
    await b.advance(6_000);
    turns[name] = b.count("user_turn") - 1;
  }
  see("A3", "BOUND-READ", `"coffee" reached the brain: ${JSON.stringify(turns)}`);
  expect(turns).toEqual({ "as written": 0, changed: 1 });
});

test("A4 the echo of a retold sentence is in the vendor's words", async () => {
  const seen: Record<string, string[]> = {};
  for (const [name, echo] of [["as written", ECHO_AS_WRITTEN], ["changed", ECHO_CHANGED]] as const) {
    const b = await bench("WINDOW-END", { brain: [says(S2), says(S1)], echo });
    b.vendor.answer = () => ({ words: "Your meeting is at three in the afternoon on Friday." });
    await b.user("When is it");
    await b.until(() => b.sentMs(OURS) === spokenMs("Your meeting is at three in the afternoon on Friday."));
    b.vendor.userSays("at three in the afternoon on Friday");
    await b.advance(8_000);
    seen[name] = b.heardByBrain.slice(1);
  }
  see("A4", "WINDOW-END", `Engine heard its own voice as the user: ${JSON.stringify(seen)}`);
  expect(seen["as written"]).toHaveLength(1);
  expect(seen["changed"]).toEqual([]);
});

test("A5 a number read correctly but written another way is never heard", async () => {
  const b = await bench("BOUND-READ", { brain: [says(S2)] });
  b.vendor.answer = () => ({ words: S2, told: "The meeting is at three p.m. on Friday." });
  await b.user("When is it");
  await b.advance(8_000);
  see("A5", "BOUND-READ", `correct sound, report "three p.m.": ${b.sentMs(OURS)} of ${spokenMs(S2)} ms heard, ${b.saidHow[0]?.how}`);
  expect(b.sentMs(OURS)).toBe(0);
  expect(b.saidHow[0]?.how).toBe("not-said");
});

test.each(ROWS)("A6 sixty seconds of sound in one burst, %s", async (row) => {
  const b = await bench(row, { brain: [says(S1)] });
  b.vendor.answer = (say) => ({ words: say.text, ms: 60_000, pace: "burst", order: "words-first" });
  await b.user("Move the meeting please");
  await b.advance(20_000);
  see("A6", row, `${b.sentMs(OURS)} of 60000 ms heard, ${b.saidHow[0]?.how}`);
  expect(b.sentMs(OURS)).toBeLessThanOrEqual(longestMs(S1));
});

test("A7 the vendor reports the right words and plays others", async () => {
  const b = await bench("BOUND-READ", { brain: [says(S2)] });
  b.vendor.answer = () => ({ words: "It is at four on Monday, all right.", told: S2, mark: OWN });
  await b.user("When is it");
  await b.advance(8_000);
  see("A7", "BOUND-READ", `${b.ownSent} ms of other words heard, recorded as ${b.saidHow[0]?.how}`);
  expect(b.ownSent).toBeGreaterThan(0);
  expect(b.saidHow[0]?.how).toBe("as-written");
});

test("A8 the final words of two phrases arrive in the wrong order", async () => {
  const b = await bench("BOUND-READ", { brain: [says(S1), says(S1)] });
  const [first, second] = [b.vendor.userStart(), b.vendor.userStart()];
  b.vendor.raw({ type: "input_audio_buffer.speech_stopped", item_id: first });
  b.vendor.raw({ type: "input_audio_buffer.speech_stopped", item_id: second });
  b.vendor.userEnd(second, "and tell Anna");
  b.vendor.userEnd(first, "Move the meeting");
  await b.advance(6_000);
  see("A8", "BOUND-READ", `the brain heard ${JSON.stringify(b.heardByBrain)}`);
  expect(b.heardByBrain.join(" ")).toContain("Move the meeting");
  expect(b.heardByBrain.join(" ")).toContain("and tell Anna");
});

test.each(ROWS)("A9 without a base address %s is refused before it leaves the machine", async (row) => {
  const vendor = new FakeVendor(DIALECTS[row]);
  const { adapter } = DIALECTS[row];
  const failed = await adapter.open({ model: adapter.model, voice: "v", langs: [], seed: [] }, vendor.call({ withBase: false }), () => undefined).then(() => "opened", () => "refused");
  await vendor.stop();
  see("A9", row, `${failed}, connections ${vendor.conns.length}`);
  expect([failed, vendor.conns.length]).toEqual(["refused", 0]);
});

test.each(ROWS)("A10 the silence between two sentences of one answer, %s", async (row) => {
  const b = await bench(row, { brain: [says("I have put the meeting on Tuesday morning.", "Everybody in the team has been told about it.")] });
  b.vendor.answer = (say) => ({ words: say.text, pace: "real", mark: say.text.startsWith("I have") ? OURS : OURS + 1 });
  await b.user("Move the meeting please");
  await b.advance(12_000);
  const end = Math.max(...b.speaker.filter((s) => s.mark === OURS).map((s) => s.end));
  const next = b.speaker.find((s) => s.mark === OURS + 1)?.at ?? Infinity;
  const asked = b.vendor.got.find((g) => g.what.kind === "say")?.at ?? 0;
  see("A10", row, `first sound ${b.speaker[0]!.at - asked} ms after the say; ${next - end} ms of silence between sentences, 200 ms of it is the fake's own delay`);
  expect(next - end).toBeLessThan(1_500);
});

test("A11 a card waits after the answer, and the silence timer ends the talk under it", async () => {
  const b = await bench("BOUND-READ", { brain: [[CALL("mail__send", { to: "Anna" }), DONE("tool_use")], says("Press Allow on the card.")], settings: { silenceMinutes: 2 } });
  await b.user("Send it to Anna");
  await b.advance(130_000, 250, () => b.mic(100));
  see("A11", "BOUND-READ", `voice_end ${b.of("voice_end")[0]?.reason} while ${b.pending.forThread(THREAD).length} card waits`);
  expect(b.of("voice_end").map((m) => m.reason)).toEqual(["silence"]);
  expect(b.pending.forThread(THREAD)).toHaveLength(1);
}, 30_000);

test("A12 a row that claims exact words changes a number", async () => {
  const heard: Record<string, number> = {};
  for (const order of ["words-first", "together", "sound-first"] as const) {
    const b = await bench("ORDER-EXACT", { brain: [says(S2)] });
    b.vendor.answer = (say) => ({ words: say.text.replace("3 pm", "4 pm"), order });
    await b.user("When is it");
    await b.advance(8_000);
    heard[order] = b.sentMs(OURS);
  }
  see("A12", "ORDER-EXACT", `the number begins ${"The meeting is at ".length * 60} ms into a sentence of ${spokenMs(S2)} ms; heard ${JSON.stringify(heard)}`);
  expect(heard["together"]).toBeGreaterThan(0);
  expect(Math.max(...Object.values(heard))).toBeLessThanOrEqual("The meeting is at ".length * 60);
});

test("A13 a vendor faster than speech sends the sound before its words", async () => {
  const heard: Record<string, number> = {};
  for (const holdBy of ["sound", "clock"] as const) {
    const b = await bench("ORDER-EXACT", { brain: [says(S1)], rules: { ...CHANGED, holdBy } });
    b.vendor.answer = (say) => ({ words: say.text, order: "sound-first" });
    await b.user("Move the meeting please");
    await b.advance(12_000);
    heard[holdBy] = b.sentMs(OURS);
  }
  see("A13", "ORDER-EXACT", `hold counted in sound or on the clock: ${JSON.stringify(heard)} of ${spokenMs(S1)} ms heard`);
  expect(heard).toEqual({ sound: 0, clock: spokenMs(S1) });
});
