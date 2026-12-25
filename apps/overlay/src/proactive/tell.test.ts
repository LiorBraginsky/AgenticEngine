import { expect, test } from "bun:test";
import { createTell } from "./tell.js";

function setup(over: { on?: boolean | undefined; active?: boolean; busy?: boolean } = {}) {
  const seen: string[] = [];
  const tell = createTell({
    voiceOn: () => Promise.resolve("on" in over ? over.on : true),
    voice: () => ({ active: over.active ?? false, ask: (text) => void seen.push(`ask ${text}`) }),
    openVoice: () => void seen.push("open voice"),
    busy: () => over.busy ?? false,
    openPalette: () => (seen.push("open palette"), Promise.resolve(true)),
    submit: (text) => void seen.push(`submit ${text}`),
  });
  return { seen, tell };
}

test("with voice on it opens the voice conversation and asks there; an open one is not opened again", async () => {
  const closed = setup();
  expect(await closed.tell("Compare apps")).toBe(true);
  expect(closed.seen).toStrictEqual(["ask “Compare apps”?", "open voice"]);
  const open = setup({ active: true });
  expect(await open.tell("Compare apps")).toBe(true);
  expect(open.seen).toStrictEqual(["ask “Compare apps”?"]);
});

test.each([[false], [undefined]])("with voice %p it asks in the palette and leaves voice off", async (on) => {
  const { seen, tell } = setup({ on });
  expect(await tell("Compare apps")).toBe(true);
  expect(seen).toStrictEqual(["open palette", "submit “Compare apps”?"]);
});

test("in the palette it does not cut into a running turn", async () => {
  const { seen, tell } = setup({ on: false, busy: true });
  expect(await tell("Compare apps")).toBe(false);
  expect(seen).toStrictEqual([]);
});
