import { expect, test } from "bun:test";
import { OutsideText } from "./outside-text.js";

const begin = (o: OutsideText) => o.turnStarted("t", false);

test("only the turn right after the one that read outside text knows about it", () => {
  const o = new OutsideText();
  const first = begin(o);
  first.read();
  first.kept();
  const second = begin(o);
  second.kept();
  expect([first.before, second.before, begin(o).before]).toStrictEqual([false, true, false]);
});

test("a dropped turn hides nothing, whether it ends before or after the next one starts", () => {
  const o = new OutsideText();
  const first = begin(o);
  first.read();
  first.kept();
  const dropped = begin(o);
  const beside = begin(o);
  dropped.dropped();
  expect([dropped.before, beside.before, begin(o).before]).toStrictEqual([true, true, true]);
  beside.kept();
  const failed = begin(o);
  failed.read();
  failed.dropped();
  expect(begin(o).before).toBe(true);
});

test("a turn that ends late does not hide what the turn beside it read", () => {
  const o = new OutsideText();
  const late = begin(o);
  const reader = begin(o);
  reader.read();
  expect(begin(o).before).toBe(true);
  reader.kept();
  late.kept();
  expect(begin(o).before).toBe(true);
});

test("without a known turn before, history counts as outside text", () => {
  const o = new OutsideText();
  expect(o.turnStarted("t", true).before).toBe(true);
  expect(o.turnStarted(undefined, true).before).toBe(true);
  expect(o.turnStarted(undefined, false).before).toBe(false);
});
