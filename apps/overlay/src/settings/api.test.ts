import { test, expect, spyOn } from "bun:test";
import { createSerial, loadSettings, MAX_WRITES, saveSettings, storeKey, updateSettings, type SettingsApiDeps } from "./api.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";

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

test("PUT with a revision sends it as a quoted If-Match; without one sends no If-Match", async () => {
  const calls: Call[] = [];
  const f = fakeFetch(200, sampleView(), calls);
  await saveSettings(deps(f), sampleView().settings, "abc123");
  await saveSettings(deps(f), sampleView().settings);
  expect((calls[0]!.init?.headers as Record<string, string>)["if-match"]).toBe('"abc123"');
  expect("if-match" in (calls[1]!.init?.headers as Record<string, string>)).toBe(false);
});

test("PUT 412 → conflict with the Engine's current view; a 412 without a view → unreachable", async () => {
  const current = { ...sampleView(), revision: "now" };
  const r = await saveSettings(deps(fakeFetch(412, { error: "conflict", ...current }, [])), sampleView().settings, "old");
  expect(r.kind).toBe("conflict");
  if (r.kind === "conflict") expect(r.view.revision).toBe("now");
  expect((await saveSettings(deps(fakeFetch(412, { error: "conflict" }, [])), sampleView().settings, "old")).kind).toBe("unreachable");
});

test("updateSettings: a write that lands between its GET and PUT is kept; the change is redone on the new copy", async () => {
  const e = revisioned();
  let once = true;
  e.hooks.beforePut = () => {
    if (!once) return;
    once = false;
    e.set({ ...e.get(), presence: { mode: "voice-only", character: "ember" } });
  };
  const r = await updateSettings(deps(e.fetchFn), (v) => ({ ...v.settings, voice: { ...v.settings.voice, replyLanguage: "uk" } }));
  expect(r.kind).toBe("ok");
  expect(e.puts.map((p) => p.status)).toEqual([412, 200]);
  expect(e.get().voice.replyLanguage).toBe("uk");
  expect(e.get().presence.mode).toBe("voice-only");
});

test("updateSettings: null from change writes nothing; also when the conflict already brought the change", async () => {
  const e = revisioned();
  expect((await updateSettings(deps(e.fetchFn), () => null)).kind).toBe("unchanged");
  expect(e.puts).toHaveLength(0);

  e.hooks.beforePut = () => e.set({ ...e.get(), voice: { ...e.get().voice, replyLanguage: "uk" } });
  const r = await updateSettings(deps(e.fetchFn), (v) =>
    v.settings.voice.replyLanguage === "uk" ? null : { ...v.settings, voice: { ...v.settings.voice, replyLanguage: "uk" } },
  );
  expect(r.kind).toBe("unchanged");
  expect(e.puts.map((p) => p.status)).toEqual([412]);
});

test("updateSettings gives up after MAX_WRITES refused writes and reports the conflict", async () => {
  const e = revisioned();
  let n = 0;
  e.hooks.beforePut = () => e.set({ ...e.get(), presence: { mode: "orb", character: n++ % 2 === 0 ? "bit" : "ember" } });
  const r = await updateSettings(deps(e.fetchFn), (v) => ({ ...v.settings, voice: { ...v.settings.voice, replyLanguage: "uk" } }));
  expect(r.kind).toBe("conflict");
  expect(e.puts).toHaveLength(MAX_WRITES);
  expect(e.get().voice.replyLanguage).toBe("auto");
});

test("updateSettings against an Engine without revisions writes unconditionally, once", async () => {
  const calls: Call[] = [];
  const r = await updateSettings(deps(fakeFetch(200, sampleView(), calls)), (v) => ({ ...v.settings, agent: "llm" }));
  expect(r.kind).toBe("ok");
  expect(calls).toHaveLength(2);
  expect("if-match" in (calls[1]!.init?.headers as Record<string, string>)).toBe(false);
});

test("a revision that is not a plain token is dropped, so the next write is unconditional rather than always refused", async () => {
  for (const bad of [42, "", 'a"b', "x\r\ny", { a: 1 }]) {
    const r = await loadSettings(deps(fakeFetch(200, { ...sampleView(), revision: bad }, [])));
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") expect("revision" in r.view).toBe(false);
  }
  const ok = await loadSettings(deps(fakeFetch(200, { ...sampleView(), revision: "0a1b2c3d4e5f6071" }, [])));
  expect(ok.kind === "ok" && ok.view.revision).toBe("0a1b2c3d4e5f6071");
});

test("storeKey sends the server's address with its key, and passes on why a changed address was refused", async () => {
  const calls: Call[] = [];
  const result = await storeKey(deps(fakeFetch(409, { error: "address_changed", detail: "The address has changed." }, calls)), "compat:lab", "typed", "https://lab.example/v1");
  expect(result).toEqual({ kind: "not-stored", detail: "The address has changed." });
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ provider: "compat:lab", value: "typed", address: "https://lab.example/v1" });
});

test("storeKey never prints the key, and its result does not carry it, on success, refusal or failure", async () => {
  const key = ["typed", "key", "value"].join("-");
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => spyOn(console, level).mockImplementation(() => {}));
  try {
    const kinds: string[] = [];
    for (const [status, body] of [[200, sampleView()], [422, { detail: "refused" }], [401, {}], [500, {}], [0, {}]] as const) {
      const calls: Call[] = [];
      const result = await storeKey(deps(fakeFetch(status, body, calls)), "anthropic", key);
      kinds.push(result.kind);
      expect(String(calls[0]!.init?.body)).toContain(key);
      expect(JSON.stringify(result)).not.toContain(key);
    }
    expect(kinds).toEqual(["ok", "not-stored", "unauthorized", "unreachable", "unreachable"]);
    const printed = spies.flatMap((s) => s.mock.calls).flat().map((x) => Bun.inspect(x)).join("\n");
    expect(printed).not.toContain(key);
  } finally {
    for (const s of spies) s.mockRestore();
  }
});
