import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { howItWent } from "./results.js";

const engine = (told: Record<string, unknown>) => ({ content: [], _meta: { engine: told } });

test("the log tells why a plan stopped and which part of the window could not be read", () => {
  const stopped: unknown = JSON.parse(readFileSync(new URL("../../../../packages/mac-helpers/control/fixtures/stopped-plan.json", import.meta.url), "utf8"));
  expect(howItWent(stopped)).toBe("ok on AXTextArea in page, plan stopped: unread, unread: AXGroup/AXApplicationLog 46% holds 3 in page");
});

test("the log names the app an action was done in by its identifier, only for Engine's own helper, and never a text", () => {
  const app = "com.apple.TextEdit";
  expect(howItWent(engine({ on: "AXTextArea", app }), false, true)).toBe("ok on AXTextArea in com.apple.TextEdit");
  expect(howItWent(engine({ on: "AXTextArea", app }))).toBe("ok on AXTextArea");
  for (const text of ["Notes", "Dear Ann see you at five", "com.apple\nDear Ann", `a.${"b".repeat(100)}`, "", 7]) expect(howItWent(engine({ app: text }), false, true)).toBe("ok");
});

test("only the kind and the size of an unread part reach the log, never a text", () => {
  for (const unread of ["nothing said", "too much", "AXImage 31% holds unknown"]) expect(howItWent(engine({ unread }))).toBe(`ok, unread: ${unread}`);
  for (const unread of ["Dear Ann", "AXGroup Dear Ann 46% holds 0", "AXGroup 46% holds 0 in page\nDear Ann", 7]) expect(howItWent(engine({ unread, stopped: "Dear Ann" }))).toBe("ok");
});
