/** Settings API client: token only in the Authorization header; result mapping. */
import { test, expect } from "bun:test";
import { createSerial, loadSettings, saveSettings, type SettingsApiDeps } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";

type Call = { url: string; init?: RequestInit };
function fakeFetch(status: number, body: unknown, calls: Call[]): SettingsApiDeps["fetchFn"] {
  return (url, init) => {
    calls.push({ url, init });
    if (status === 0) return Promise.reject(new Error("network"));
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
}
const deps = (fetchFn: SettingsApiDeps["fetchFn"]): SettingsApiDeps => ({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 });

test("GET ok → view", async () => {
  const r = await loadSettings(deps(fakeFetch(200, sampleView(), [])));
  expect(r.kind).toBe("ok");
  if (r.kind === "ok") expect(r.view.settings.voice.stt).toBe("parakeet-tdt-0.6b-v3-uk");
});
test("GET 401 → unauthorized", async () => {
  expect((await loadSettings(deps(fakeFetch(401, { error: "Unauthorized" }, [])))).kind).toBe("unauthorized");
});
test("network error → unreachable", async () => {
  expect((await loadSettings(deps(fakeFetch(0, {}, [])))).kind).toBe("unreachable");
});
test("a body that is not a view → unreachable", async () => {
  expect((await loadSettings(deps(fakeFetch(200, { nope: 1 }, [])))).kind).toBe("unreachable");
});
test("PUT 400 → invalid with the engine's issues", async () => {
  const r = await saveSettings(deps(fakeFetch(400, { error: "invalid", issues: ["models.brain: unsupported provider"] }, [])), sampleView().settings);
  expect(r).toEqual({ kind: "invalid", issues: ["models.brain: unsupported provider"] });
});
test("PUT sends JSON to /settings with the token only in Authorization", async () => {
  const calls: Call[] = [];
  const settings = sampleView().settings;
  await saveSettings(deps(fakeFetch(200, sampleView(), calls)), settings);
  const c = calls[0]!;
  expect(c.url).toBe("http://127.0.0.1:7777/settings");
  expect(c.url).not.toContain("TOK");
  expect(c.init?.method).toBe("PUT");
  const headers = c.init?.headers as Record<string, string>;
  expect(headers.Authorization).toBe("Bearer TOK");
  expect(headers["content-type"]).toBe("application/json");
  expect(JSON.parse(String(c.init?.body))).toEqual(settings);
  expect(String(c.init?.body)).not.toContain("TOK");
});

test("createSerial runs tasks one at a time, in order, and survives a failed task", async () => {
  const serial = createSerial();
  const log: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const a = serial(async () => { log.push("a start"); await gate; log.push("a end"); return 1; });
  const b = serial(() => { log.push("b"); return Promise.reject(new Error("x")); });
  const c = serial(() => { log.push("c"); return Promise.resolve(3); });
  await Promise.resolve();
  expect(log).toEqual(["a start"]);
  release();
  expect(await a).toBe(1);
  await expect(b).rejects.toThrow("x");
  expect(await c).toBe(3);
  expect(log).toEqual(["a start", "a end", "b", "c"]);
});
