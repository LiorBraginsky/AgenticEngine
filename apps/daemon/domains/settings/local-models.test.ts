import { afterAll, beforeAll, expect, test } from "bun:test";
import { defaultSettings } from "./schema.js";
import { listLocalModels } from "./local-models.js";

/** A real loopback server that speaks Ollama's OpenAI-compatible /v1/models. */
let ollama: ReturnType<typeof Bun.serve>;
let reply: () => Response = () => Response.json({ object: "list", data: [{ id: "qwen3:8b" }, { id: "llama3.2:3b" }, { id: "qwen3:8b" }] });
const seen: { path: string; auth: string | null }[] = [];

beforeAll(() => {
  ollama = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push({ path: new URL(req.url).pathname, auth: req.headers.get("authorization") });
      return reply();
    },
  });
});
afterAll(async () => {
  await ollama.stop(true);
});

function settingsAt(baseUrl: string) {
  const s = defaultSettings();
  s.endpoints = { ollama: { baseUrl, profile: "ollama" }, remote: { baseUrl: "https://api.example.com/v1", profile: "generic" } };
  return s;
}

test("lists the models of a loopback endpoint, sorted and unique, without sending a key", async () => {
  const r = await listLocalModels(settingsAt(`http://127.0.0.1:${ollama.port}/v1`), "ollama");
  expect(r).toEqual({ reachable: true, models: ["llama3.2:3b", "qwen3:8b"] });
  expect(seen.at(-1)).toEqual({ path: "/v1/models", auth: null });
});

test("refuses a remote endpoint and an unknown or inherited name without any request", async () => {
  const before = seen.length;
  let called = false;
  const spy = async () => {
    called = true;
    return new Response("{}");
  };
  const s = settingsAt(`http://127.0.0.1:${ollama.port}/v1`);
  expect(await listLocalModels(s, "remote", spy)).toEqual({ reachable: false, reason: "not_loopback" });
  expect(await listLocalModels(s, "nope", spy)).toEqual({ reachable: false, reason: "unknown_endpoint" });
  expect(await listLocalModels(s, "constructor", spy)).toEqual({ reachable: false, reason: "unknown_endpoint" });
  expect(called).toBe(false);
  expect(seen.length).toBe(before);
});

test("nothing listening → unreachable; a non-Ollama reply → bad_reply", async () => {
  const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = closed.port;
  await closed.stop(true);
  expect(await listLocalModels(settingsAt(`http://127.0.0.1:${port}/v1`), "ollama")).toEqual({ reachable: false, reason: "unreachable" });
  reply = () => Response.json({ hello: "world" });
  expect(await listLocalModels(settingsAt(`http://127.0.0.1:${ollama.port}/v1`), "ollama")).toEqual({ reachable: false, reason: "bad_reply" });
  reply = () => new Response("x".repeat(300 * 1024));
  expect(await listLocalModels(settingsAt(`http://127.0.0.1:${ollama.port}/v1`), "ollama")).toEqual({ reachable: false, reason: "bad_reply" });
  // A chunked body (no Content-Length) is cut off as it streams, not read whole first.
  let sent = 0;
  reply = () =>
    new Response(
      new ReadableStream({
        pull(c) {
          sent += 64 * 1024;
          if (sent > 64 * 1024 * 1024) c.close();
          else c.enqueue(new Uint8Array(64 * 1024).fill(32));
        },
      }),
    );
  expect(await listLocalModels(settingsAt(`http://127.0.0.1:${ollama.port}/v1`), "ollama")).toEqual({ reachable: false, reason: "bad_reply" });
  expect(sent).toBeLessThan(32 * 1024 * 1024); // stopped long before the 64 MB end (socket buffers pull some ahead)
  reply = () => new Response("nope", { status: 500 });
  expect(await listLocalModels(settingsAt(`http://127.0.0.1:${ollama.port}/v1`), "ollama")).toEqual({ reachable: false, reason: "unreachable" });
});

test("a server the catalogue knows on this Mac is asked at its usual address when the settings do not name it; the settings' address wins", async () => {
  const asked: string[] = [];
  const spy = async (u: string) => {
    asked.push(u);
    return Response.json({ data: [{ id: "m-1" }] });
  };
  const s = defaultSettings();
  expect(Object.hasOwn(s.endpoints, "lmstudio")).toBe(false);
  expect(await listLocalModels(s, "lmstudio", spy)).toEqual({ reachable: true, models: ["m-1"] });
  expect(asked).toEqual(["http://127.0.0.1:1234/v1/models"]);
  s.endpoints["lmstudio"] = { baseUrl: "http://127.0.0.1:5555/v1", profile: "generic" };
  await listLocalModels(s, "lmstudio", spy);
  expect(asked.at(-1)).toBe("http://127.0.0.1:5555/v1/models");
});
