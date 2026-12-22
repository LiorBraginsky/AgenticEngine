import { test, expect } from "bun:test";
import { normalizeFactText, dedupConnectorKey } from "./normalize-fact-text.js";

test("normalizeFactText: lowercases, trims whitespace, strips trailing punct, strips surrounding quotes", () => {
  expect(normalizeFactText("  Hello World!  ")).toBe("hello world");
  expect(normalizeFactText('"quoted"')).toBe("quoted");
  expect(normalizeFactText("[remembered] deploy is yeet.sh")).toBe("deploy is yeet.sh");
  expect(normalizeFactText("NFKC fiffligature")).toBe("nfkc fiffligature");
});

test("v2-08 refined-B: dedupConnectorKey collapses closed connectors but NEVER negations/quantifiers", () => {
  expect(dedupConnectorKey("favorite color is blue")).toBe(dedupConnectorKey("favorite color blue"));
  expect(dedupConnectorKey("the user likes blue")).toBe(dedupConnectorKey("user likes blue"));
  expect(dedupConnectorKey("favorite color is not blue")).not.toBe(dedupConnectorKey("favorite color is blue"));
  expect(dedupConnectorKey("favorite color is not blue")).not.toBe(dedupConnectorKey("favorite color blue"));
  expect(dedupConnectorKey("some users like blue")).not.toBe(dedupConnectorKey("users like blue"));
  expect(dedupConnectorKey("theory of colour")).toBe("theory of colour");
});
