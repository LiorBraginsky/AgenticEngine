/**
 * The overlay GETs that now go through the daemon client: what they do where the client and the
 * old hand-written requests differ. A thread id the client refuses (empty, ".", "..", ill-formed
 * Unicode) sends nothing and reads as unreachable; a rituals view with no answer throws an Error;
 * a liveness URL without the threads path is taken as the daemon base.
 */
import { describe, expect, test } from "bun:test";
import { runMemoryCheck } from "./memory-liveness.js";
import { fetchThread } from "./memory/memory-api.js";
import { createRitualsApi } from "./rituals/api.js";

const BASE = "http://127.0.0.1:7777";
const TOKEN = ["tok", "test", "gets"].join("-");

function recorder(answer: () => Promise<Response>): { urls: string[]; fetchFn: (url: string, init?: RequestInit) => Promise<Response> } {
  const urls: string[] = [];
  return { urls, fetchFn: (url) => { urls.push(url); return answer(); } };
}

describe("a refused thread id sends nothing", () => {
  for (const id of ["", ".", "..", "\uD800"]) {
    test(`fetchThread(${JSON.stringify(id)}) → unreachable`, async () => {
      const { urls, fetchFn } = recorder(() => Promise.resolve(new Response("{}", { status: 200 })));
      expect(await fetchThread({ fetchFn, baseUrl: BASE, token: TOKEN }, id)).toEqual({ kind: "unreachable" });
      expect(urls).toEqual([]);
    });
  }
});

test("rituals view: no answer from the daemon rejects with an Error", async () => {
  const { urls, fetchFn } = recorder(() => Promise.reject(new TypeError("Failed to fetch")));
  const view = createRitualsApi({ fetchFn, baseUrl: BASE, token: () => TOKEN }).view();
  await expect(view).rejects.toThrow(new Error("rituals: unreachable"));
  expect(urls).toEqual([`${BASE}/rituals`]);
});

test("liveness: a URL without the threads path is the daemon base, and the check still goes out", async () => {
  const { urls, fetchFn } = recorder(() => Promise.resolve(new Response(JSON.stringify({ threads: [1] }), { status: 200 })));
  expect(await runMemoryCheck(fetchFn, BASE, TOKEN)).toEqual({ state: "connected", detail: "1 thread" });
  expect(urls).toEqual([`${BASE}/memory/threads`]);
});
