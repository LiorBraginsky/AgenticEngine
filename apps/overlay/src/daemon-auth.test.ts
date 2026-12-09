import { expect, test } from "bun:test";
import { createAuthTokenReader } from "./daemon-auth.js";

test("reads once, trims, and shares the result", async () => {
  let reads = 0;
  const read = createAuthTokenReader(async () => { reads++; return "  tok-test\n"; });
  expect(await read()).toBe("tok-test");
  expect(await read()).toBe("tok-test");
  expect(reads).toBe(1);
});

test("a failed read is not memoised: the next call retries", async () => {
  let reads = 0;
  const read = createAuthTokenReader(async () => {
    reads++;
    if (reads === 1) throw new Error("no token file");
    return "tok-test";
  });
  await expect(read()).rejects.toThrow("no token file");
  expect(await read()).toBe("tok-test");
  expect(reads).toBe(2);
});
