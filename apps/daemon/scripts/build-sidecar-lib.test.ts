import { test, expect } from "bun:test";
import { bunTargetFor, parseRustHostTriple, sidecarPaths } from "./build-sidecar-lib.js";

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
  expect(p.binary).toBe("/r/apps/overlay/src-tauri/target/sidecar/agentic-daemon-aarch64-apple-darwin");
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
