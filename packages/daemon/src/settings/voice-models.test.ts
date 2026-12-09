import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VOICE_HELPERS, VOICE_MODELS, type HfSource } from "./catalog.js";
import {
  downloadArgv,
  downloadEnv,
  hfCacheRoot,
  isInstalled,
  repoDir,
  uvDownloader,
  VoiceModelLibrary,
  type VoiceModelDownloader,
} from "./voice-models.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "voice-models-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";

/** Lay out one repo the way huggingface_hub does: blobs, a snapshot of links, refs/main. */
function fakeRepo(cache: string, repo: string, opts: { incomplete?: boolean; ref?: string; files?: boolean } = {}): void {
  const d = repoDir(cache, repo);
  mkdirSync(join(d, "blobs"), { recursive: true });
  mkdirSync(join(d, "refs"), { recursive: true });
  mkdirSync(join(d, "snapshots", SHA, "mlx"), { recursive: true });
  writeFileSync(join(d, "blobs", "aaa"), "x".repeat(1000));
  if (opts.files !== false) symlinkSync(join(d, "blobs", "aaa"), join(d, "snapshots", SHA, "mlx", "model.safetensors"));
  if (opts.incomplete) writeFileSync(join(d, "blobs", "bbb.incomplete"), "y".repeat(500));
  writeFileSync(join(d, "refs", "main"), `${opts.ref ?? SHA}\n`);
}

test("cache root follows huggingface_hub's order", () => {
  expect(hfCacheRoot({ HF_HUB_CACHE: "/a", HF_HOME: "/b" }, "/h")).toBe("/a");
  expect(hfCacheRoot({ HF_HOME: "/b", XDG_CACHE_HOME: "/c" }, "/h")).toBe("/b/hub");
  expect(hfCacheRoot({ XDG_CACHE_HOME: "/c" }, "/h")).toBe("/c/huggingface/hub");
  expect(hfCacheRoot({}, "/h")).toBe("/h/.cache/huggingface/hub");
});

test("installed: refs/main names a snapshot with files and nothing is incomplete", () => {
  fakeRepo(dir, "org/done");
  expect(isInstalled(dir, { repo: "org/done" })).toEqual({ installed: true, bytes: 1000 });
});

test("not installed: absent, partial, empty snapshot, or a ref that is not a hash", () => {
  expect(isInstalled(dir, { repo: "org/none" }).installed).toBe(false);
  fakeRepo(dir, "org/partial", { incomplete: true });
  expect(isInstalled(dir, { repo: "org/partial" })).toEqual({ installed: false, bytes: 1500 });
  fakeRepo(dir, "org/empty", { files: false });
  expect(isInstalled(dir, { repo: "org/empty" }).installed).toBe(false);
  fakeRepo(dir, "org/evil", { ref: "../../../etc" });
  expect(isInstalled(dir, { repo: "org/evil" }).installed).toBe(false);
});

test("a dangling snapshot link does not count as installed", () => {
  fakeRepo(dir, "org/gone");
  rmSync(join(repoDir(dir, "org/gone"), "blobs", "aaa"));
  expect(isInstalled(dir, { repo: "org/gone" }).installed).toBe(false);
});

test("every downloadable catalogue entry has a repo; the system voice is built in", () => {
  for (const m of VOICE_MODELS) {
    if (m.id === "macos-say") expect(m.source).toBeUndefined();
    else expect(m.source?.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
  }
  for (const h of VOICE_HELPERS) expect(h.source.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } });
  expect(lib.state("macos-say")).toEqual({ state: "builtin" });
  expect(lib.state("kokoro-en").state).toBe("missing");
});

/** A downloader the test drives by hand. */
function manualDownloader(): VoiceModelDownloader & { calls: HfSource[]; finish: (err?: Error) => void } {
  const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const calls: HfSource[] = [];
  return {
    calls,
    download(source) {
      calls.push(source);
      return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
    },
    finish(err) {
      const p = pending.shift();
      if (!p) throw new Error("nothing pending");
      if (err) p.reject(err);
      else p.resolve();
    },
  };
}

async function until(cond: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await Bun.sleep(1);
  }
}

test("downloads run one at a time; the next waits as queued; a finished one reads as installed", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  expect(lib.request("kokoro-en")).toBe(true);
  expect(lib.request("qwen3-tts-ru")).toBe(true);
  expect(lib.request("kokoro-en")).toBe(true); // a repeat is a no-op, not a second download
  await until(() => d.calls.length === 1);
  expect(lib.state("kokoro-en").state).toBe("downloading");
  expect(lib.state("qwen3-tts-ru").state).toBe("queued");
  fakeRepo(dir, "mlx-community/Kokoro-82M-bf16");
  d.finish();
  await until(() => d.calls.length === 2);
  expect(lib.state("kokoro-en").state).toBe("installed");
  expect(lib.state("qwen3-tts-ru").state).toBe("downloading");
  expect(d.calls.map((c) => c.repo)).toEqual(["mlx-community/Kokoro-82M-bf16", "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16"]);
  d.finish();
  await lib.settled();
});

test("a failure is reported with its reason and can be retried", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("whisper-large-v3-turbo");
  await until(() => d.calls.length === 1);
  d.finish(new Error("download failed (exit 1)"));
  await lib.settled();
  expect(lib.state("whisper-large-v3-turbo")).toEqual({ state: "failed", bytes: 0, detail: "download failed (exit 1)" });
  lib.request("whisper-large-v3-turbo");
  await until(() => d.calls.length === 2);
  expect(lib.state("whisper-large-v3-turbo").state).toBe("downloading");
  d.finish();
  await lib.settled();
});

test("no downloader: requests are refused, unknown ids too, installed or built-in ones are no-ops", () => {
  const off = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } });
  expect(off.canDownload).toBe(false);
  expect(off.request("kokoro-en")).toBe(false);
  const d = manualDownloader();
  const on = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  expect(on.request("not-a-model")).toBe(false);
  expect(on.request("macos-say")).toBe(true);
  expect(d.calls.length).toBe(0);
});

test("the subprocess env carries no API keys or tokens", () => {
  const env = downloadEnv({
    PATH: "/usr/bin",
    HOME: "/Users/x",
    HF_HOME: "/hf",
    HTTPS_PROXY: "http://proxy",
    ANTHROPIC_API_KEY: "sk-ant-test-not-a-key",
    OPENAI_API_KEY: "sk-test-not-a-key",
    HF_TOKEN: "hf_test_not_a_token",
    AGENTIC_DATA_DIR: "/data",
  });
  expect(env).toEqual({ HF_HUB_DISABLE_TELEMETRY: "1", PATH: "/usr/bin", HOME: "/Users/x", HF_HOME: "/hf", HTTPS_PROXY: "http://proxy" });
});

test("argv: repo and patterns are arguments, never part of the code string", () => {
  const argv = downloadArgv({ repo: "org/name", include: ["a/*.json", "b"] });
  expect(argv.slice(0, 7)).toEqual(["uv", "run", "--no-project", "--quiet", "--with", "huggingface_hub", "python"]);
  expect(argv[8]).not.toContain("org/name");
  expect(argv.slice(9)).toEqual(["org/name", "a/*.json", "b"]);
});

/** A stand-in for uv: records its argv and env under $HOME, exits with the given code. */
function fakeUv(code: number): string {
  const p = join(dir, "fake-uv");
  writeFileSync(p, `#!/bin/sh\nprintf '%s\\n' "$@" > "$HOME/argv.txt"\nenv > "$HOME/env.txt"\nexit ${code}\n`);
  chmodSync(p, 0o755);
  return p;
}

test("uvDownloader runs the real subprocess with the filtered env", async () => {
  const dl = uvDownloader({ PATH: "/usr/bin:/bin", HOME: dir, ANTHROPIC_API_KEY: "sk-ant-test-not-a-key" }, fakeUv(0));
  await dl.download({ repo: "org/name", include: ["x"] });
  const argv = readFileSync(join(dir, "argv.txt"), "utf8").trim().split("\n");
  expect(argv.slice(-2)).toEqual(["org/name", "x"]);
  const env = readFileSync(join(dir, "env.txt"), "utf8");
  expect(env).not.toContain("ANTHROPIC_API_KEY");
  expect(env).toContain("HF_HUB_DISABLE_TELEMETRY=1");
});

test("uvDownloader: a failing exit or a missing uv rejects with a short reason", async () => {
  await expect(uvDownloader({ PATH: "/usr/bin:/bin", HOME: dir }, fakeUv(3)).download({ repo: "o/n" })).rejects.toThrow("exit 3");
  await expect(uvDownloader({ PATH: "/usr/bin:/bin", HOME: dir }, join(dir, "no-such-uv")).download({ repo: "o/n" })).rejects.toThrow(
    "uv is not installed",
  );
});
