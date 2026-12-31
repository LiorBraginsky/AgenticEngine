import { afterEach, describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { vendorsIn } from "../../packages/e2e/src/arch/graph.js";
import { DONE, says, TEXT, type Bench } from "./bench.js";
import { DIALECTS, type Row } from "./fake/dialects.js";
import { OURS, spokenMs } from "./fake/server.js";
import { gateLevel } from "./gate.js";
import type { LiveGuarantees } from "./live.js";
import { see } from "./results.test-util.js";
import { bench, closeAll } from "./with-bench.test-util.js";

const S1 = "I can do that.";
const S2 = "The meeting is at 3 pm on Friday.";

afterEach(async () => {
  expect(await closeAll()).not.toContain(1);
});

const dataOf = (row: Row): LiveGuarantees => DIALECTS[row].adapter.guarantees;

async function script(line: Row, data: Row): Promise<{ b: Bench; seen: Record<string, unknown> }> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const b = await bench(line, { guarantees: { ...dataOf(data), userStart: dataOf(line).userStart, wordsDuringSpeech: dataOf(line).wordsDuringSpeech, turnEnd: dataOf(line).turnEnd }, limits: DIALECTS[data].adapter.limits, brain: [says(S1), [promise, TEXT(S1), DONE("end")], says(S2)] });
  b.vendor.answer = (say) => ({ words: say.text.replace("3 pm", "4 pm") });
  await b.user("a normal question");
  await b.advance(12_000);
  const normal = b.sentMs(OURS);
  b.vendor.userSays("one it answers itself");
  await b.advance(1_000);
  b.vendor.own("Sure, the weather is fine.", 2_000);
  await b.advance(100);
  resolve();
  await b.advance(12_000);
  const own = { heard: b.ownSent, why: b.events.flatMap((e) => (e.kind === "dropped" && e.ms > 0 ? [e.why] : []))[0], cancels: b.vendor.cancels().length };
  const before = b.sentMs(OURS);
  await b.user("when is it");
  await b.advance(12_000);
  return { b, seen: { normal, own, changed: { heard: b.sentMs(OURS) - before, how: b.saidHow.at(-1)?.how } } };
}

describe("L12 two rows of data, one port", () => {
  test("the outcomes differ as the data says", async () => {
    const bound = (await script("BOUND-READ", "BOUND-READ")).seen;
    const window = (await script("WINDOW-END", "WINDOW-END")).seen;
    see("L12", "BOUND-READ", JSON.stringify(bound));
    see("L12", "WINDOW-END", JSON.stringify(window));
    expect(bound).toEqual({ normal: spokenMs(S1), own: { heard: 0, why: "unasked", cancels: 1 }, changed: { heard: 0, how: "not-said" } });
    expect(window).toEqual({ normal: spokenMs(S1), own: { heard: 0, why: "outside", cancels: 0 }, changed: { heard: spokenMs(S2), how: "differently" } });
  });

  test("swapped: a line that gives more than its data says behaves as the data says", async () => {
    const { seen } = await script("BOUND-READ", "WINDOW-END");
    see("L12", "BOUND-READ", `with the data of WINDOW-END: ${JSON.stringify(seen)}`);
    expect(seen).toEqual({ normal: spokenMs(S1), own: { heard: 0, why: "outside", cancels: 0 }, changed: { heard: spokenMs(S2), how: "differently" } });
  });

  test("swapped: a line that gives less than its data says is silent, never wrong", async () => {
    const { seen } = await script("WINDOW-END", "BOUND-READ");
    see("L12", "WINDOW-END", `with the data of BOUND-READ: ${JSON.stringify(seen)}`);
    expect(seen).toMatchObject({ normal: 0, own: { heard: 0 }, changed: { heard: 0, how: "not-said" } });
  });

  test("no vendor name outside the adapters, the fakes and the tests", async () => {
    const found: Record<string, string[]> = {};
    for await (const file of new Glob("*.ts").scan(import.meta.dir)) {
      const names = vendorsIn(await Bun.file(`${import.meta.dir}/${file}`).text());
      if (names.length > 0) found[file] = names;
    }
    see("L12", "-", `vendor names outside vendors/ and fake/: ${JSON.stringify(found)}`);
    expect(found).toEqual({});
  });

  test("a row with no tie, no end mark and no report is refused", () => {
    expect(gateLevel({ ...dataOf("WINDOW-NOEND"), reportsWords: false })).toBe("refused");
    expect(Object.values(DIALECTS).map((d) => gateLevel(d.adapter.guarantees))).toEqual(["bound", "ordered", "window", "window"]);
  });
});
