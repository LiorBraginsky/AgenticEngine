import { expect, test } from "bun:test";
import { listRemoteModels, remoteServer } from "./remote-models.js";

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

test("only a server the catalogue names over https is asked, for its tool-calling models, without a key", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const r = await listRemoteModels("openrouter", async (url, init) => {
    seen.push({ url, ...(init ? { init } : {}) });
    return json({
      data: [
        { id: "a/one", name: "One", pricing: { prompt: "0", completion: "0" } },
        { id: "b/two", pricing: { prompt: "0.000001", completion: "0.000002" } },
        { id: "b/two", name: "dup" },
        { id: "bad id with spaces" },
      ],
    });
  });
  expect(r).toEqual({ reachable: true, models: [{ id: "a/one", name: "One", free: true }, { id: "b/two", name: "b/two", free: false }] });
  expect(seen[0]!.url).toBe("https://openrouter.ai/api/v1/models?supported_parameters=tools");
  expect(new Headers(seen[0]!.init?.headers).get("authorization")).toBeNull();
  expect(seen[0]!.init?.redirect).toBe("error");
});

test("any other name is refused without a request; a broken reply is reported", async () => {
  let asked = 0;
  const count = async (): Promise<Response> => {
    asked++;
    return json({});
  };
  expect(remoteServer("ollama")).toBeUndefined();
  expect(await listRemoteModels("custom", count)).toEqual({ reachable: false, reason: "unknown_endpoint" });
  expect(await listRemoteModels("http://evil.example", count)).toEqual({ reachable: false, reason: "unknown_endpoint" });
  expect(asked).toBe(0);
  expect(await listRemoteModels("openrouter", async () => json({ data: "x" }))).toEqual({ reachable: false, reason: "bad_reply" });
  expect(await listRemoteModels("openrouter", async () => json({}, 500))).toEqual({ reachable: false, reason: "unreachable" });
});
