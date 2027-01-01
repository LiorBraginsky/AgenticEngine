import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadError, listFiles, type DownloadOptions } from "@agentic/kernel";
import { ENGINE_MODELS } from "./catalog.js";
import { EngineModelLibrary, engineModelsInUse, servedId } from "./engine-models.js";
import { engineModelsRoutes, engineModelsView } from "./engine-models-routes.js";
import { defaultSettings } from "./schema.js";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const first = ENGINE_MODELS[0]!;
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function setup(opts: { available?: boolean; fail?: DownloadError } = {}) {
  dir = mkdtempSync(join(tmpdir(), "em-"));
  const restarts: number[] = [];
  const calls: { url: string; dest: string; opts: DownloadOptions }[] = [];
  let release: () => void = () => {};
  const server = {
    available: opts.available ?? true,
    models: () => listFiles(dir).filter((f) => f.name.endsWith(".gguf")),
    restart: async () => {
      restarts.push(1);
    },
  };
  const download = (url: string, dest: string, o: DownloadOptions): Promise<void> => {
    calls.push({ url, dest, opts: o });
    o.onProgress?.(1000, o.bytes);
    return new Promise<void>((resolve, reject) => {
      release = () => {
        if (opts.fail) return reject(opts.fail);
        writeFileSync(dest, "x");
        resolve();
      };
    });
  };
  const lib = new EngineModelLibrary({ server, modelsDir: dir, download });
  return { lib, calls, restarts, finish: () => release() };
}

test("a download is pinned to the catalogue's URL, size and SHA-256, shows progress, then the server starts again", async () => {
  const t = setup();
  expect(t.lib.states()[first.id]).toEqual({ state: "missing", bytes: first.bytes });
  expect(t.lib.request(first.id)).toBe(true);
  await flush();
  expect(t.calls).toHaveLength(1);
  expect(t.calls[0]!.url).toBe(first.url);
  expect(t.calls[0]!.dest).toBe(join(dir, first.file));
  expect(t.calls[0]!.opts).toMatchObject({ bytes: first.bytes, sha256: first.sha256 });
  expect(t.lib.states()[first.id]).toEqual({ state: "downloading", bytes: first.bytes, done: 1000 });
  expect(t.lib.request(first.id)).toBe(false);
  t.finish();
  await flush();
  expect(t.lib.states()[first.id]).toEqual({ state: "installed", bytes: first.bytes });
  expect(t.restarts).toHaveLength(1);
  expect(t.lib.request(first.id)).toBe(false);
});

test("a failed download says why in plain words and can be asked again", async () => {
  const t = setup({ fail: new DownloadError("sha256", "x") });
  t.lib.request(first.id);
  await flush();
  t.finish();
  await flush();
  expect(t.lib.states()[first.id]).toMatchObject({ state: "failed", detail: "The file did not match its checksum and was deleted." });
  expect(t.restarts).toHaveLength(0);
  expect(t.lib.request(first.id)).toBe(true);
});

test("no download without the bundled server; unknown ids are refused", () => {
  const t = setup({ available: false });
  expect(t.lib.canDownload).toBe(false);
  expect(t.lib.request(first.id)).toBe(false);
  expect(t.lib.knows("nope")).toBe(false);
});

test("remove deletes the file and restarts the server, but not a model a role uses", () => {
  const t = setup();
  writeFileSync(join(dir, first.file), "x");
  const s = defaultSettings();
  s.models.brain = `openai-compat:${servedId(first)}@engine`;
  expect(engineModelsInUse(s)).toEqual(new Set([servedId(first)]));
  expect(t.lib.remove(first.id, engineModelsInUse(s))).toEqual({ ok: false, error: "in_use" });
  expect(t.lib.remove(first.id, new Set())).toEqual({ ok: true });
  expect(listFiles(dir)).toEqual([]);
  expect(t.restarts).toHaveLength(1);
});

test("routes: the view lists the catalogue and states; download answers 202; remove refuses a model in use with 409", async () => {
  const t = setup();
  const s = defaultSettings();
  const routes = engineModelsRoutes({ engineModels: t.lib, settings: { get: () => s }, readJson: async (r) => ({ ok: true, body: await r.json() }) });
  const view = (await routes["settings.engine-models"]().json()) as ReturnType<typeof engineModelsView>;
  expect(view.server).toBe("engine");
  expect(view.models.map((m) => m.id)).toEqual(ENGINE_MODELS.map((m) => m.id));
  const post = (body: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(body) });
  expect((await routes["settings.engine-models-download"](post({ model: first.id }))).status).toBe(202);
  expect((await routes["settings.engine-models-download"](post({ model: "nope" }))).status).toBe(400);
  writeFileSync(join(dir, ENGINE_MODELS[1]!.file), "x");
  s.models.brain = `openai-compat:${servedId(ENGINE_MODELS[1]!)}@engine`;
  expect((await routes["settings.engine-models-remove"](post({ model: ENGINE_MODELS[1]!.id }))).status).toBe(409);
  const none = engineModelsRoutes({ settings: { get: () => s }, readJson: async () => ({ ok: true, body: {} }) });
  expect(none["settings.engine-models"]().status).toBe(404);
});

test("usedBytes counts Engine's model files that are really on disk, a half download too, and drops after a remove", async () => {
  const t = setup();
  const routes = engineModelsRoutes({ engineModels: t.lib, settings: { get: () => defaultSettings() }, readJson: async (r) => ({ ok: true, body: await r.json() }) });
  const used = async (res: Response | Promise<Response>): Promise<unknown> => ((await (await res).json()) as { usedBytes?: number }).usedBytes;
  expect(await used(routes["settings.engine-models"]())).toBe(0);
  writeFileSync(join(dir, first.file), "x".repeat(700));
  writeFileSync(join(dir, `${ENGINE_MODELS[1]!.file}.part`), "x".repeat(30));
  writeFileSync(join(dir, "server.log"), "x".repeat(9));
  expect(await used(routes["settings.engine-models"]())).toBe(730);
  const remove = new Request("http://x", { method: "POST", body: JSON.stringify({ model: first.id }) });
  expect(await used(routes["settings.engine-models-remove"](remove))).toBe(30);
});

test("parts left by a cut-off download are dropped, models and other files stay, and a running download is not touched", async () => {
  const t = setup();
  const names = (): string[] => listFiles(dir).map((f) => f.name);
  for (const name of ["a.gguf", "b.gguf.part", "notes.part"]) writeFileSync(join(dir, name), "x");
  t.lib.dropForgottenParts();
  expect(names()).toEqual(["a.gguf", "notes.part"]);
  t.lib.request(first.id);
  await flush();
  writeFileSync(join(dir, `${first.file}.part`), "x");
  t.lib.dropForgottenParts();
  expect(names()).toContain(`${first.file}.part`);
  t.finish();
  await flush();
});
