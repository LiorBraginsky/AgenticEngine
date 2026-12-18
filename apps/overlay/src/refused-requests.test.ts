/**
 * A path parameter the daemon client refuses (empty, ".", "..", ill-formed Unicode) sends nothing:
 * each overlay client answers with its own "could not reach the Engine" result, never a request.
 */
import { describe, expect, test } from "bun:test";
import * as connectors from "./connectors/connectors-api.js";
import { createRitualsApi } from "./rituals/api.js";

const BASE = "http://127.0.0.1:7777";
const TOKEN = ["tok", "test", "refused"].join("-");
const REFUSED = ["", ".", "..", "\uD800"];

function recorder(): { calls: string[]; fetchFn: (url: string, init?: RequestInit) => Promise<Response> } {
  const calls: string[] = [];
  return { calls, fetchFn: (url) => { calls.push(url); return Promise.resolve(new Response("{}", { status: 200 })); } };
}

describe("a refused path parameter sends nothing", () => {
  for (const id of REFUSED) {
    test(`connectors (${JSON.stringify(id)}) → unreachable`, async () => {
      const { calls, fetchFn } = recorder();
      const deps = { fetchFn, baseUrl: BASE, token: TOKEN };
      const results = [
        await connectors.updateConnector(deps, id, { enabled: false }),
        await connectors.checkConnector(deps, id),
        await connectors.deleteConnector(deps, id),
        await connectors.addFromCatalog(deps, id),
        await connectors.startOAuth(deps, id),
      ];
      expect(results).toEqual(Array.from({ length: 5 }, () => ({ kind: "unreachable" })));
      expect(calls).toEqual([]);
    });

    test(`rituals (${JSON.stringify(id)}) → undefined / false`, async () => {
      const { calls, fetchFn } = recorder();
      const api = createRitualsApi({ fetchFn, baseUrl: BASE, token: () => TOKEN });
      expect(await api.start(id, "thread-1")).toBeUndefined();
      const oks = [
        await api.skip(id),
        await api.setRitualEnabled(id, true),
        await api.deleteRitual(id),
        await api.setCommitment(id, { status: "done" }),
        await api.deleteCommitment(id),
      ];
      expect(oks).toEqual([false, false, false, false, false]);
      expect(calls).toEqual([]);
    });
  }

});
