import { expect, test } from "bun:test";
import { ScreenSeen } from "@agentic/contracts";
import { describeWindow, MAX_LISTING_CHARS } from "./describe.js";

const rect = { x: 100, y: 50, w: 1000, h: 500 };
type Raw = { parent: number | null; role: string; label?: string; value?: string; rect?: typeof rect; marks?: string[] };
const seen = (nodes: Raw[], partial = false): ScreenSeen =>
  ScreenSeen.parse({ id: 1, ok: true, window: { app: "Bank", title: "Home", rect }, nodes: nodes.map((n, i) => ({ n: i, rect, ...n })), partial, blind: false });

test("the model gets blocks with ids, words, state and place, without empty wrappers", () => {
  const { text, whole } = describeWindow(
    seen([
      { parent: null, role: "AXWindow", label: "Home" },
      { parent: 0, role: "AXGroup" },
      { parent: 1, role: "AXGroup", rect: { x: 100, y: 50, w: 500, h: 100 } },
      { parent: 2, role: "AXStaticText", value: "Balance" },
      { parent: 2, role: "AXStaticText", value: "$ 1,204" },
      { parent: 0, role: "AXGroup" },
      { parent: 0, role: "AXButton", label: "Send", marks: ["disabled"] },
      { parent: 6, role: "AXStaticText", value: "Send" },
      { parent: 0, role: "AXCheckBox", label: "Monthly", value: "1" },
      { parent: 0, role: "AXButton" },
    ]),
  );
  expect(text.split("\n")).toEqual([
    's0 window "Home" [left 0% top 0%, 100×100%]',
    "  s2 group [left 0% top 0%, 50×20%]",
    '    s3 text "Balance"',
    '    s4 text "$ 1,204"',
    '  s6 button "Send" (disabled)',
    '  s8 check box "Monthly" = "1"',
    "  s9 button",
  ]);
  expect(whole).toBe(true);
});

test("a long window is shortened inside its texts first, and says when something is left out", () => {
  const rows = (count: number, length: number): Raw[] => [
    { parent: null, role: "AXWindow" },
    ...Array.from({ length: count }, (_, i) => ({ parent: 0, role: "AXStaticText", value: `${i} ${"x".repeat(length)}` })),
  ];
  const shortened = describeWindow(seen(rows(60, 500)));
  expect(shortened.whole).toBe(true);
  expect(shortened.text).toContain("s60 text");
  const tooMany = describeWindow(seen(rows(1400, 30)));
  expect(tooMany.whole).toBe(false);
  expect(tooMany.text.length).toBeLessThanOrEqual(MAX_LISTING_CHARS);
  expect(describeWindow(seen(rows(2, 3), true)).whole).toBe(false);
});

test("the field under a long chat is told also when the messages do not fit", () => {
  const chat: Raw[] = [
    { parent: null, role: "AXWindow" },
    ...Array.from({ length: 900 }, (_, i) => ({ parent: 0, role: "AXStaticText", value: `message ${i} ${"x".repeat(30)}` })),
    { parent: 0, role: "AXTextArea", label: "Write a message" },
    { parent: 0, role: "AXButton", label: "Send" },
  ];
  const { text, whole } = describeWindow(seen(chat));
  expect(text).toContain('s901 text area "Write a message"');
  expect(text).toContain('s902 button "Send"');
  expect(text).toContain("message 0 ");
  expect(text).not.toContain("message 899 ");
  expect(text.length).toBeLessThanOrEqual(MAX_LISTING_CHARS);
  expect(whole).toBe(false);
  const buttons = chat.map((node) => (node.role === "AXStaticText" ? { ...node, role: "AXButton" } : node));
  expect(describeWindow(seen(buttons)).text).toContain('s902 button "Send"');
});
