import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFiles, type DownloadOptions } from "@agentic/kernel";
import { EngineModelLibrary } from "./engine-models.js";
import { engineModelsRoutes } from "./engine-models-routes.js";
import { HUB_MAX_REPLY_BYTES, HUB_PUBLISHERS, pickHubFile, searchHub, type FetchFn } from "./hub-catalog.js";
import { defaultSettings } from "./schema.js";

const SHA = "a".repeat(64);
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

/** A fake Hub: the list answer and one tree per repository. */
function hub(list: unknown, trees: Record<string, unknown> = {}) {
  const urls: string[] = [];
  const fetchFn: FetchFn = async (url) => {
    urls.push(url);
    const u = new URL(url);
    if (u.pathname === "/api/models") return json(list);
    const m = /^\/api\/models\/(.+)\/tree\/main$/.exec(u.pathname);
    if (m && trees[m[1]!] !== undefined) return json(trees[m[1]!]);
    return json({ error: "not found" }, 404);
  };
  return { urls, fetchFn };
}

const pub = HUB_PUBLISHERS[0]!;

test("search asks for GGUF repositories by downloads and keeps only known publishers without their own code", async () => {
  const h = hub([
    { id: `${pub}/good-GGUF`, downloads: 10, likes: 2, tags: ["gguf", "license:apache-2.0"] },
    { id: "stranger/model-GGUF", downloads: 99, likes: 1, tags: ["gguf"] },
    { id: `${pub}/runs-code-GGUF`, downloads: 5, likes: 1, tags: ["gguf", "custom_code"] },
    { id: `${pub}/no-gguf`, downloads: 5, likes: 1, tags: ["safetensors"] },
    { id: "not a repo", tags: ["gguf"] },
  ]);
  const r = await searchHub(h.fetchFn, "  small model ");
  expect(r).toEqual([{ repo: `${pub}/good-GGUF`, publisher: pub, downloads: 10, likes: 2, licence: "apache-2.0" }]);
  const u = new URL(h.urls[0]!);
  expect(u.origin).toBe("https://huggingface.co");
  expect(Object.fromEntries(u.searchParams)).toMatchObject({ filter: "gguf", sort: "downloads", search: "small model" });
});

test("search answers null when the Hub does not answer with a list", async () => {
  expect(await searchHub(hub({ error: "x" }).fetchFn, "")).toBeNull();
  expect(await searchHub(async () => { throw new Error("offline"); }, "")).toBeNull();
  expect(await searchHub(async () => new Response("[" + " ".repeat(HUB_MAX_REPLY_BYTES) + "]"), "")).toBeNull();
});

test("a pick resolves to one whole file with the Hub's size and SHA-256, preferring a mid-size quantization", async () => {
  const repo = `${pub}/m-GGUF`;
  const h = hub([], {
    [repo]: [
      { type: "file", path: "README.md", size: 10 },
      { type: "file", path: "m-Q8_0.gguf", lfs: { oid: SHA, size: 9e9 } },
      { type: "file", path: "m-Q4_K_M.gguf", lfs: { oid: SHA, size: 5e9 } },
      { type: "file", path: "m-Q4_K_M-00001-of-00002.gguf", lfs: { oid: SHA, size: 1e9 } },
      { type: "file", path: "mmproj-m-Q4_K_M.gguf", lfs: { oid: SHA, size: 1e8 } },
      { type: "file", path: "../evil.gguf", lfs: { oid: SHA, size: 1 } },
      { type: "file", path: "m-Q4_0.gguf", lfs: { oid: "nope", size: 4e9 } },
    ],
  });
  const r = await pickHubFile(h.fetchFn, repo, "apache-2.0");
  expect(r).toEqual({
    ok: true,
    model: {
      id: `hub:${repo}`,
      name: "m-Q4_K_M",
      file: "m-Q4_K_M.gguf",
      url: `https://huggingface.co/${repo}/resolve/main/m-Q4_K_M.gguf`,
      bytes: 5e9,
      sha256: SHA,
      licence: "apache-2.0",
      licenceUrl: `https://huggingface.co/${repo}`,
      recommended: false,
      note: `From ${repo} on Hugging Face.`,
    },
  });
});

test("a pick refuses an unknown publisher without asking the Hub, and says when no file fits", async () => {
  const h = hub([], { [`${pub}/split-GGUF`]: [{ type: "file", path: "x-00001-of-00003.gguf", lfs: { oid: SHA, size: 1 } }] });
  expect(await pickHubFile(h.fetchFn, "stranger/x-GGUF", "")).toEqual({ ok: false, reason: "not_allowed" });
  expect(h.urls).toEqual([]);
  expect(await pickHubFile(h.fetchFn, `${pub}/split-GGUF`, "")).toEqual({ ok: false, reason: "no_file" });
  expect(await pickHubFile(h.fetchFn, `${pub}/missing`, "")).toEqual({ ok: false, reason: "unreachable" });
});

test("a file without a lowercase 64-digit SHA-256 or without a plain name is refused even when nothing better is there", async () => {
  const repo = `${pub}/only-one-GGUF`;
  const pickOnly = (path: string, oid: unknown) => pickHubFile(hub([], { [repo]: [{ type: "file", path, lfs: { oid, size: 5e9 } }] }).fetchFn, repo, "");
  expect(await pickOnly("m-Q4_K_M.gguf", SHA)).toMatchObject({ ok: true });
  for (const oid of [undefined, "", "nope", SHA.slice(1), `${SHA}0`, SHA.toUpperCase()]) {
    expect([oid, await pickOnly("m-Q4_K_M.gguf", oid)]).toEqual([oid, { ok: false, reason: "no_file" }]);
  }
  for (const path of ["../m-Q4_K_M.gguf", "sub/m-Q4_K_M.gguf", "/m-Q4_K_M.gguf", ".m-Q4_K_M.gguf", "sub\\m-Q4_K_M.gguf"]) {
    expect([path, await pickOnly(path, SHA)]).toEqual([path, { ok: false, reason: "no_file" }]);
  }
});

// ── through the routes and the library ──

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function routes(fetchFn: FetchFn) {
  dir = mkdtempSync(join(tmpdir(), "hub-"));
  const calls: { url: string; opts: DownloadOptions }[] = [];
  const server = { available: true, models: () => listFiles(dir).filter((f) => f.name.endsWith(".gguf")), restart: async () => {} };
  const lib = new EngineModelLibrary({
    server,
    modelsDir: dir,
    download: async (url, dest, opts) => {
      calls.push({ url, opts });
      writeFileSync(dest, "x");
    },
  });
  const r = engineModelsRoutes({ engineModels: lib, settings: { get: () => defaultSettings() }, readJson: async (req) => ({ ok: true, body: await req.json() }), hubFetch: fetchFn });
  return { r, lib, calls };
}

const post = (body: unknown): Request => new Request("http://127.0.0.1/settings/engine-models/add", { method: "POST", body: JSON.stringify(body) });

test("adding a catalogue repository downloads its pinned file; the model then lists itself as installed", async () => {
  const repo = `${pub}/m-GGUF`;
  const t = routes(hub([], { [repo]: [{ type: "file", path: "m-Q4_K_M.gguf", lfs: { oid: SHA, size: 5e9 } }] }).fetchFn);
  const res = await t.r["settings.engine-models-add"](post({ repo, licence: "apache-2.0" }));
  expect(res.status).toBe(202);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(t.calls[0]).toMatchObject({ url: `https://huggingface.co/${repo}/resolve/main/m-Q4_K_M.gguf`, opts: { bytes: 5e9, sha256: SHA } });
  expect(t.lib.states()[`hub:${repo}`]).toEqual({ state: "installed", bytes: 5e9 });
});

test("a model file from an earlier run is listed by its name, and can be removed", async () => {
  const t = routes(hub([]).fetchFn);
  writeFileSync(join(dir, "old-Q4_K_M.gguf"), "xx");
  const m = t.lib.catalogue().find((e) => e.file === "old-Q4_K_M.gguf");
  expect(m).toMatchObject({ id: "file:old-Q4_K_M", name: "old-Q4_K_M", bytes: 2, recommended: false });
  expect(t.lib.request("file:old-Q4_K_M")).toBe(false);
  expect(t.lib.remove("file:old-Q4_K_M", new Set())).toEqual({ ok: true });
  expect(t.lib.catalogue().some((e) => e.id === "file:old-Q4_K_M")).toBe(false);
});

test("the routes refuse a repository outside the catalogue and report an unreachable Hub", async () => {
  const t = routes(hub({ nope: 1 }).fetchFn);
  const bad = await t.r["settings.engine-models-add"](post({ repo: "stranger/x" }));
  expect(bad.status).toBe(400);
  const list = await t.r["settings.model-catalog"](new Request("http://127.0.0.1/settings/model-catalog?q=x"));
  expect(list.status).toBe(502);
});
