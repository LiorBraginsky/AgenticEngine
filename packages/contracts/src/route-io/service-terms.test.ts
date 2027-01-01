import { expect, test } from "bun:test";
import { ServiceTerms } from "../index.js";

const terms = { text: "Northwind keeps recordings for 9 days.", at: "https://north.invalid/data" };
const brief = { badge: "Kept 9 days", line: "Northwind keeps your recordings", points: [{ title: "How long", text: "9 days." }] };

test("the short version of a service's data terms is optional and comes through whole", () => {
  expect(ServiceTerms.parse(terms)).toStrictEqual(terms);
  expect(ServiceTerms.parse({ ...terms, brief })).toStrictEqual({ ...terms, brief });
});

test("a short version with a part missing is refused, never shown half empty", () => {
  for (const part of [{ badge: "" }, { line: "" }, { points: [] }, { points: [{ title: "How long" }] }]) {
    expect(ServiceTerms.safeParse({ ...terms, brief: { ...brief, ...part } }).success).toBe(false);
  }
});
