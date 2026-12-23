import { test, expect, spyOn, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEmbeddingProvider } from "./embedding-provider-selector.js";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env["EMBEDDING_PROVIDER"];
});
afterEach(() => {
  if (saved === undefined) delete process.env["EMBEDDING_PROVIDER"];
  else process.env["EMBEDDING_PROVIDER"] = saved;
});

test("EMBEDDING_PROVIDER=fixture => a FixtureEmbeddingProvider", () => {
  process.env["EMBEDDING_PROVIDER"] = "fixture";
  const provider = buildEmbeddingProvider();
  expect(provider).not.toBeNull();
  expect(provider!.id).toBe("fixture");
});

test("EMBEDDING_PROVIDER=none => null", () => {
  process.env["EMBEDDING_PROVIDER"] = "none";
  const provider = buildEmbeddingProvider();
  expect(provider).toBeNull();
});

test("unknown EMBEDDING_PROVIDER id => null + a loud console.error (never throws)", () => {
  process.env["EMBEDDING_PROVIDER"] = "nonexistent-provider-xyz";
  const errSpy = spyOn(console, "error").mockImplementation(() => {});
  const provider = buildEmbeddingProvider();
  expect(errSpy).toHaveBeenCalled();
  errSpy.mockRestore();
  expect(provider).toBeNull();
});

test("EMBEDDING_PROVIDER unset => defaults to local-wasm (construction only — no I/O, no download)", () => {
  delete process.env["EMBEDDING_PROVIDER"];
  const dataDir = mkdtempSync(join(tmpdir(), "embedding-provider-selector-"));
  const autodownload = process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
  process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = "1";
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in this test"));
  try {
    const provider = buildEmbeddingProvider({ dataDir });
    expect(provider).not.toBeNull();
    expect(provider!.id).toBe("local-wasm");
    expect(network).not.toHaveBeenCalled();
    expect(readdirSync(dataDir)).toEqual([]);
  } finally {
    network.mockRestore();
    if (autodownload === undefined) delete process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
    else process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = autodownload;
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("without a data dir of its own it looks for the model in the engine's data folder", async () => {
  delete process.env["EMBEDDING_PROVIDER"];
  const chosen = mkdtempSync(join(tmpdir(), "embedding-data-dir-"));
  const before = { dataDir: process.env["AGENTIC_DATA_DIR"], download: process.env["AGENTIC_EMBED_AUTODOWNLOAD"] };
  process.env["AGENTIC_DATA_DIR"] = chosen;
  delete process.env["AGENTIC_EMBED_AUTODOWNLOAD"];
  const errors = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await buildEmbeddingProvider()!.warmup?.();
    expect(String(errors.mock.calls[0]?.[0])).toContain(join(chosen, "models"));
  } finally {
    errors.mockRestore();
    if (before.dataDir === undefined) delete process.env["AGENTIC_DATA_DIR"];
    else process.env["AGENTIC_DATA_DIR"] = before.dataDir;
    if (before.download !== undefined) process.env["AGENTIC_EMBED_AUTODOWNLOAD"] = before.download;
    rmSync(chosen, { recursive: true, force: true });
  }
});
