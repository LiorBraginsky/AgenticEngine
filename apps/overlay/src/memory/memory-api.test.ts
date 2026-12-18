/**
 * memory-api — token-gated reads, checked with the route's schema. ADR-0013: Bearer header ONLY.
 * Fake fetchFn records the (url, init) it was called with; no real network.
 */
import { test, expect } from "bun:test";
import { fetchConversationPage, fetchFacts, type MemoryApiDeps } from "./memory-api.js";

function fakeFetch(status: number, body: unknown, calls: { url: string; init?: RequestInit }[]) {
  return (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (status === 0) return Promise.reject(new Error("network"));
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
}
function deps(fetchFn: MemoryApiDeps["fetchFn"]): MemoryApiDeps {
  return { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
}
const PAGE = { messages: [{ id: "m1", role: "user", content: "hi", created_at: 5 }], next_before: "abc_-1" };

test("fetchConversationPage 200 → ok with the parsed page", async () => {
  const r = await fetchConversationPage(deps(fakeFetch(200, PAGE, [])));
  expect(r).toEqual({ kind: "ok", data: PAGE });
});
test("fetchConversationPage sends limit and before as a query; the token only in the header", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  await fetchConversationPage(deps(fakeFetch(200, PAGE, calls)), "abc_-1", 40);
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/memory/conversation?limit=40&before=abc_-1");
  expect(calls[0]!.url).not.toContain("TOK");
  expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer TOK");
});
test("a reply that does not match the schema is not trusted → unreachable", async () => {
  expect((await fetchConversationPage(deps(fakeFetch(200, { messages: [{ id: 1 }] }, [])))).kind).toBe("unreachable");
  expect((await fetchFacts(deps(fakeFetch(200, { facts: "nope" }, [])))).kind).toBe("unreachable");
});
test("401 → unauthorized; 500 and a network error → unreachable", async () => {
  expect((await fetchFacts(deps(fakeFetch(401, { error: "Unauthorized" }, [])))).kind).toBe("unauthorized");
  expect((await fetchFacts(deps(fakeFetch(500, {}, [])))).kind).toBe("unreachable");
  expect((await fetchConversationPage(deps(fakeFetch(0, {}, [])))).kind).toBe("unreachable");
});
test("fetchFacts 200 → ok with the facts", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fact = { id: "f1", fact: "likes tea", provenance: "thread:x", scope: "global", expiry: null, confidence: 1, authored_by: "machine" };
  const r = await fetchFacts(deps(fakeFetch(200, { facts: [fact] }, calls)));
  expect(r).toEqual({ kind: "ok", data: { facts: [fact] } });
  expect(calls[0]!.url).toBe("http://127.0.0.1:7777/memory/facts");
});
