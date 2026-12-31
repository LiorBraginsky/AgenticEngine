import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SecondLookAsked } from "./second-look.js";

const asked: unknown = JSON.parse(readFileSync(join(import.meta.dir, "../../mac-helpers/control/fixtures/second-look.json"), "utf8"));

test("what the program sends when a press needs a second look fits the contract", () => {
  expect(SecondLookAsked.parse(asked)._meta.engine).toMatchObject({ then: "press_checked", look: { name: "Buy now", around: ["Total: 40 EUR"] } });
  expect(SecondLookAsked.safeParse({ ...(asked as object), isError: false }).success).toBe(false);
});
