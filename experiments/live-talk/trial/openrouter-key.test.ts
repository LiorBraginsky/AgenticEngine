import { expect, test } from "bun:test";
import { checkOpenRouterKey } from "./openrouter-key.js";

test("only a 401 says that the key itself is refused", async () => {
  const answers = [200, 401, 403, 500].map((status) => checkOpenRouterKey("k", () => Promise.resolve(new Response("{}", { status }))));
  expect(await Promise.all(answers)).toEqual(["works", "refused", "unknown", "unknown"]);
  expect(await checkOpenRouterKey("k", () => Promise.reject(new Error("offline")))).toBe("unknown");
});
