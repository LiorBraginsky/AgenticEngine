import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { MAC_HELPERS, SIDECAR_NAME, bunTargetFor, parseRustHostTriple, sidecarPaths } from "./build-sidecar-lib.js";

test("parseRustHostTriple reads the host line of rustc -vV", () => {
  const out = "rustc 1.92.0 (abc 2026-01-01)\nbinary: rustc\nhost: aarch64-apple-darwin\nrelease: 1.92.0\n";
  expect(parseRustHostTriple(out)).toBe("aarch64-apple-darwin");
  expect(parseRustHostTriple("rustc 1.92.0\n")).toBeNull();
});

test("bunTargetFor maps both Mac triples and refuses an unknown one", () => {
  expect(bunTargetFor("aarch64-apple-darwin")).toBe("bun-darwin-arm64");
  expect(bunTargetFor("x86_64-apple-darwin")).toBe("bun-darwin-x64");
  expect(bunTargetFor("riscv64gc-unknown-linux-gnu")).toBeNull();
});

test("sidecarPaths names the binary the way Tauri externalBin expects", () => {
  const p = sidecarPaths("/r/apps/overlay/src-tauri", "aarch64-apple-darwin");
  expect(p.binary).toBe("/r/apps/overlay/src-tauri/target/sidecar/Engine Core-aarch64-apple-darwin");
  expect(p.ortDir).toBe("/r/apps/overlay/src-tauri/target/sidecar/ort-wasm");
  expect(p.voiceDir).toBe("/r/apps/overlay/src-tauri/target/sidecar/voice-worker");
});

test("uv is pinned per Mac triple with a SHA-256, and not offered elsewhere", async () => {
  const { UV_VERSION, uvReleaseFor } = await import("./build-sidecar-lib.js");
  const arm = uvReleaseFor("aarch64-apple-darwin")!;
  expect(arm.url).toBe(`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-aarch64-apple-darwin.tar.gz`);
  expect(arm.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(uvReleaseFor("x86_64-apple-darwin")?.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(uvReleaseFor("x86_64-unknown-linux-gnu")).toBeNull();
  expect(sidecarPaths("/s", "aarch64-apple-darwin").binDir).toBe("/s/target/sidecar/bin");
});

test("the model server is pinned for Apple Silicon only, and only the server's own files are kept", async () => {
  const { MODEL_SERVER_BUILD, modelServerFilesToKeep, modelServerReleaseFor } = await import("./build-sidecar-lib.js");
  expect(modelServerReleaseFor("aarch64-apple-darwin")?.url).toBe(`https://github.com/ggml-org/llama.cpp/releases/download/${MODEL_SERVER_BUILD}/llama-${MODEL_SERVER_BUILD}-bin-macos-arm64.tar.gz`);
  expect(modelServerReleaseFor("x86_64-apple-darwin")).toBeNull();
  const release = [
    "llama-server", "llama-cli", "ggml-rpc-server", "LICENSE",
    "libllama-server-impl.dylib", "libllama-cli-impl.dylib",
    "libggml.dylib", "libggml.1.dylib", "libggml.1.3.0.dylib",
    "libggml-metal.1.dylib", "libllama-common.1.dylib", "libllama-common.1.2.0.dylib", "libmtmd.1.dylib",
  ];
  expect(modelServerFilesToKeep(release)).toEqual([
    "LICENSE", "libggml-metal.1.dylib", "libggml.1.dylib", "libllama-common.1.dylib", "libllama-server-impl.dylib", "libmtmd.1.dylib", "llama-server",
  ]);
  expect(sidecarPaths("/s", "aarch64-apple-darwin").modelServerDir).toBe("/s/target/sidecar/model-server");
});

test("every program of ours in the app has a name that starts with Engine, and the shell starts it by that name", () => {
  const tauri = resolve(import.meta.dir, "../../../apps/overlay/src-tauri");
  const read = (file: string): string => readFileSync(join(tauri, file), "utf8");
  const conf = JSON.parse(read("tauri.conf.json")) as { mainBinaryName?: string };
  const bundle = JSON.parse(read("tauri.bundle.conf.json")) as { bundle: { externalBin: string[] } };
  expect(conf.mainBinaryName).toBe("Engine");
  expect(bundle.bundle.externalBin).toEqual([`target/sidecar/${SIDECAR_NAME}`]);
  const started = [SIDECAR_NAME, ...MAC_HELPERS.map((h) => h.file)];
  for (const name of started) {
    expect(name).toMatch(/^Engine [A-Z]/);
    expect(read("src/sidecar.rs")).toContain(`"${name}"`);
  }
});

test("the app asks for the oldest macOS that every part of local voice runs on", () => {
  const root = resolve(import.meta.dir, "../../..");
  const Lock = z.object({ package: z.array(z.object({ name: z.string(), wheels: z.array(z.object({ url: z.string() })).default([]) })) });
  const { package: parts } = Lock.parse(Bun.TOML.parse(readFileSync(join(root, "packages/voice-worker/voice_worker.py.lock"), "utf8")));
  const oldestFor = (urls: string[]): number => Math.min(...urls.flatMap((url) => /macosx_(\d+)_\d+_(?:arm64|universal2)/.exec(url)?.[1] ?? []).map(Number));
  const needed = parts.map((p) => oldestFor(p.wheels.map((w) => w.url))).filter(Number.isFinite);
  expect(needed.length).toBeGreaterThan(10);
  const conf = JSON.parse(readFileSync(join(root, "apps/overlay/src-tauri/tauri.bundle.conf.json"), "utf8")) as { bundle: { macOS: { minimumSystemVersion?: string } } };
  expect(conf.bundle.macOS.minimumSystemVersion).toBe(`${Math.max(...needed)}.0`);
});
