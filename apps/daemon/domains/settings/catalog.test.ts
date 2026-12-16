import { expect, test } from "bun:test";
import { SUPPORTED_PROVIDERS } from "../models/config.js";
import { PROVIDERS } from "./catalog.js";

test("every selectable catalogue vendor is one the model layer can build, and vice versa", () => {
  const selectable = PROVIDERS.filter((p) => !p.comingSoon).map((p) => p.vendor).sort();
  expect(selectable).toEqual([...SUPPORTED_PROVIDERS].sort());
});
