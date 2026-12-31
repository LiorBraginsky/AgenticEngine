import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LookedAtFinal, SecondLookAsked } from "./second-look.js";

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dir, "../../mac-helpers/control/fixtures", name), "utf8"));
const asked = fixture("second-look.json");

test("what the program sends when a press needs a second look fits the contract", () => {
  expect(SecondLookAsked.parse(asked)._meta.engine).toMatchObject({ then: "press_checked", look: { name: "Buy now", around: ["Total: 40 EUR"] } });
  expect(SecondLookAsked.safeParse({ ...(asked as object), isError: false }).success).toBe(false);
});

test("what the program tells before a card fits the contract, with the place that a send is allowed in", () => {
  const told = fixture("look-final.json");
  expect(LookedAtFinal.parse(told)._meta.engine).toMatchObject({ look: { name: "Send" }, lines: [{ text: "Chats" }, { text: "Ann" }], holds: "I come at 5" });
  expect(LookedAtFinal.safeParse(asked).success).toBe(false);
});
