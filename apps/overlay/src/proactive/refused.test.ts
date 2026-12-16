/**
 * A request the daemon client refuses to build (a path parameter that is empty, a dot segment or
 * not well-formed Unicode) is never sent and reads as "could not reach the Engine".
 */
import { expect, test } from "bun:test";
import { reached } from "../settings/api.js";
import { postCardEvent } from "./api.js";

test("a card event with an id the route cannot carry is not sent and reads as failed", async () => {
  const urls: string[] = [];
  const fetchFn = (url: string): Promise<Response> => {
    urls.push(url);
    return Promise.resolve(new Response(null, { status: 204 }));
  };
  const deps = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  for (const id of ["", ".", "..", "\ud800"]) expect(await postCardEvent(deps, id, "opened")).toBe("failed");
  expect(urls).toEqual([]);
});

test("the settings and proactive clients read a refused send as unreached, like a network failure", () => {
  expect(reached({ kind: "refused", reason: "bad id" })).toBeNull();
  expect(reached({ kind: "network" })).toBeNull();
});
