import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VOICE_HELPERS, VOICE_MODELS, type HfSource } from "./catalog.js";
import {
  downloadArgv,
  downloadEnv,
  HF_HUB_REQUIREMENT,
  hfCacheRoot,
  isInstalled,
  newlyChosenModels,
  noLongerChosenModels,
  snapshotComplete,
  repoDir,
  uvDownloader,
  uvLibraries,
  VoiceModelLibrary,
  voiceModelsInUse,
  RECHECK_LIBRARIES_MS,
  type VoiceModelDownloader,
} from "./voice-models.js";
import { defaultSettings } from "./schema.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "voice-models-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";

const requiredFiles = (repo: string): string[] =>
  ([...VOICE_MODELS, ...VOICE_HELPERS].find((m) => m.source?.repo === repo)?.source?.required ?? []).map((f) => f.replaceAll("*", "safetensors"));

function putFiles(repo: string, sha: string, files: readonly string[]): void {
  for (const f of files) {
    const at = join(repoDir(dir, repo), "snapshots", sha, f);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, "x");
  }
}

function fakeRepo(cache: string, repo: string, opts: { incomplete?: boolean; ref?: string; files?: boolean } = {}): void {
  const d = repoDir(cache, repo);
  mkdirSync(join(d, "blobs"), { recursive: true });
  mkdirSync(join(d, "refs"), { recursive: true });
  mkdirSync(join(d, "snapshots", SHA, "mlx"), { recursive: true });
  writeFileSync(join(d, "blobs", "aaa"), "x".repeat(1000));
  if (opts.files !== false) symlinkSync(join(d, "blobs", "aaa"), join(d, "snapshots", SHA, "mlx", "model.safetensors"));
  if (opts.files !== false) putFiles(repo, SHA, requiredFiles(repo));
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

test("a model fixed to one version counts as installed only when that version is there", () => {
  fakeRepo(dir, "org/fixed", { ref: "f".repeat(40) });
  expect(isInstalled(dir, { repo: "org/fixed", revision: SHA })).toEqual({ installed: true, bytes: 1000 });
  expect(isInstalled(dir, { repo: "org/fixed", revision: "a".repeat(40) }).installed).toBe(false);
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

test("an update cut half way does not take the whole older copy away: it is used again, as the hub library will find it", () => {
  const repo = VOICE_MODELS.find((m) => m.id === "holos-uk")!.source!;
  fakeRepo(dir, repo.repo, { ref: "f".repeat(40) });
  const at = repoDir(dir, repo.repo);
  for (const f of ["config.json", "voices.npz"]) writeFileSync(join(at, "snapshots", SHA, "mlx", f), "x");
  mkdirSync(join(at, "snapshots", "f".repeat(40), "mlx"), { recursive: true });
  writeFileSync(join(at, "snapshots", "f".repeat(40), "mlx", "config.json"), "new");
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } });
  expect(lib.absent(["holos-uk"])).toEqual([]);
  expect(readFileSync(join(at, "refs", "main"), "utf8")).toBe(SHA);

  writeFileSync(join(at, "refs", "main"), "f".repeat(40));
  rmSync(join(at, "snapshots", SHA), { recursive: true });
  expect(lib.absent(["holos-uk"])).toEqual(["holos-uk"]);
  expect(readFileSync(join(at, "refs", "main"), "utf8")).toBe("f".repeat(40));
});

test("weights alone, or one voice of many, are not a whole model: the older whole copy is used, and with none the model reads as missing", () => {
  const cut = "f".repeat(40);
  const whole = [...VOICE_MODELS, ...VOICE_HELPERS].filter((m) => m.source !== undefined && !m.source.include);
  expect(whole.map((m) => m.id)).toEqual(["whisper-large-v3-turbo", "kokoro-en", "qwen3-tts-ru", "zonos3-mini", "silero-vad", "smart-turn-v3"]);
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } });
  for (const { id, source } of whole) {
    const { repo } = source!;
    const files = requiredFiles(repo);
    fakeRepo(dir, repo, { ref: cut });
    putFiles(repo, cut, id === "kokoro-en" ? files.filter((f) => !f.startsWith("voices/") || f === "voices/af_heart.safetensors") : files.filter((f) => f !== "config.json"));
    const main = join(repoDir(dir, repo), "refs", "main");
    expect([id, lib.state(id).state, readFileSync(main, "utf8")]).toEqual([id, "installed", SHA]);

    writeFileSync(main, cut);
    rmSync(join(repoDir(dir, repo), "snapshots", SHA), { recursive: true });
    expect([id, lib.state(id).state]).toEqual([id, "missing"]);
    putFiles(repo, cut, files);
    expect([id, lib.state(id).state]).toEqual([id, "installed"]);
  }
});

test("a download cut half way over a whole older copy gives that copy back once it has ended, not while it runs", async () => {
  const next = "f".repeat(40);
  const repo = "mlx-community/silero-vad";
  fakeRepo(dir, repo, { ref: next });
  putFiles(repo, next, ["model.safetensors"]);
  const main = join(repoDir(dir, repo), "refs", "main");
  rmSync(join(repoDir(dir, repo), "snapshots", SHA, "config.json"));
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("silero-vad");
  await until(() => d.calls.length === 1);
  putFiles(repo, SHA, ["config.json"]);
  expect(lib.state("silero-vad").state).toBe("downloading");
  expect(lib.absent(["silero-vad"])).toEqual(["silero-vad"]);
  expect(readFileSync(main, "utf8").trim()).toBe(next);
  lib.stop("silero-vad");
  await lib.settled();
  expect(lib.state("silero-vad").state).toBe("installed");
  expect(readFileSync(main, "utf8")).toBe(SHA);
  expect(new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).absent(["silero-vad"])).toEqual([]);
});

test("refs/main that walks to a real folder of weights outside the cache is not followed", () => {
  const cache = join(dir, "hub");
  const ref = "../../../outside";
  fakeRepo(cache, "org/evil", { ref });
  mkdirSync(join(dir, "outside"));
  writeFileSync(join(dir, "outside", "model.safetensors"), "x");
  expect(readFileSync(join(repoDir(cache, "org/evil"), "snapshots", ref, "model.safetensors"), "utf8")).toBe("x");
  expect(isInstalled(cache, { repo: "org/evil" })).toEqual({ installed: false, bytes: 1000 });
});

test("an old *.incomplete leftover does not block; a fresh one does", () => {
  fakeRepo(dir, "org/left", { incomplete: true });
  const old = (Date.now() - 60 * 60 * 1000) / 1000;
  utimesSync(join(repoDir(dir, "org/left"), "blobs", "bbb.incomplete"), old, old);
  expect(isInstalled(dir, { repo: "org/left" }).installed).toBe(true);
});

const PARAKEET_UK_ROOT_FILES = [".gitattributes", "README.md", "config.json", "generation_config.json", "model.safetensors", "processor_config.json", "tokenizer.json", "tokenizer_config.json"];
const REAL_REPO_FILES: Record<string, readonly string[]> = {
  "ihnatov-yuri/parakeet-tdt-0.6b-v3-uk": [...PARAKEET_UK_ROOT_FILES, "coreml/fp16/parakeet-tdt-0.6b-v3/config.json", "coreml/fp16/parakeet-tdt-0.6b-v3/parakeet_vocab.json"],
  "nvidia/parakeet-tdt-0.6b-v3": [".gitattributes", "README.md", "config.json", "generation_config.json", "model.safetensors", "parakeet-tdt-0.6b-v3.nemo", "parakeet-tdt-0.6b-v3.q8_0.gguf", "processor_config.json", "tokenizer.json", "tokenizer_config.json"],
  "libradev/engine-parakeet": PARAKEET_UK_ROOT_FILES,
  "patriotyk/HolosTTS": ["mlx/config.json", "mlx/model.safetensors", "mlx/voices.npz"],
  "bgub/pokka": [
    "README.md", "pokka-mini-q8/config.json", "pokka-mini-q8/model.safetensors", "pokka-q8/assets/en_us.json.gz", "pokka-q8/config.json",
    "pokka-q8/frontend-pin.json", "pokka-q8/model.safetensors", "pokka-q8/tokenizer-v5.json", "pokka-q8/voices/ATTRIBUTION.md",
    "pokka-q8/voices/presets/uk.safetensors", "pokka-q8/voices/voices.json",
  ],
};

test("every include pattern matches a file the real repo has", () => {
  for (const m of VOICE_MODELS) {
    if (!m.source?.include) continue;
    const files = REAL_REPO_FILES[m.source.repo];
    expect(files).toBeDefined();
    const fetched = files!.filter((f) => m.source!.include!.some((g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(f)));
    expect(snapshotComplete(fetched, m.source)).toBe(true);
    expect(fetched.some((f) => f.startsWith("coreml/") || f.endsWith(".nemo") || f.endsWith(".gguf"))).toBe(false);
  }
});

test("a model with ready voices has its default among them, each voice once, and names the source of every voice whose licence asks for it", () => {
  const withVoices = VOICE_MODELS.filter((m) => m.voices);
  expect(withVoices.map((m) => m.id)).toContain("pokka");
  for (const m of withVoices) {
    const ids = m.voices!.map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(m.voices!.map((v) => v.label)).size).toBe(ids.length);
    expect(ids).toContain(m.defaultVoice!);
    expect(m.voices!.filter((v) => !m.languages.includes(v.lang))).toEqual([]);
    expect(m.voices!.filter((v) => !["CC0-1.0", "CC-BY-4.0", "Apache-2.0"].includes(v.license))).toEqual([]);
    expect(m.voices!.filter((v) => v.license !== "CC0-1.0" && !v.credit)).toEqual([]);
  }
});

test("include patterns must each match a file; a whole repo needs a weights file", () => {
  const parakeet = VOICE_MODELS.find((m) => m.id === "parakeet-tdt-0.6b-v3-uk")!.source!;
  const all = PARAKEET_UK_ROOT_FILES.filter((f) => !f.startsWith(".") && f !== "README.md");
  expect(snapshotComplete(all, parakeet)).toBe(true);
  expect(snapshotComplete(all.filter((f) => f !== "model.safetensors"), parakeet)).toBe(false);
  const holos = VOICE_MODELS.find((m) => m.id === "holos-uk")!.source!;
  expect(snapshotComplete(["mlx/config.json", "mlx/model.safetensors", "mlx/voices.npz"], holos)).toBe(true);
  expect(snapshotComplete(["mlx/config.json"], holos)).toBe(false);
  expect(snapshotComplete(["config.json"], { repo: "o/n" })).toBe(false);
  expect(snapshotComplete(["config.json", "model.safetensors"], { repo: "o/n" })).toBe(true);
  expect(snapshotComplete([], { repo: "o/n" })).toBe(false);
});

test("a clean exit with the files still missing is reported as a failure", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  await until(() => d.calls.length === 1);
  d.finish();
  await lib.settled();
  expect(lib.state("kokoro-en")).toEqual({ state: "failed", bytes: 0, detail: "download finished but some model files are missing" });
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

function manualDownloader(): VoiceModelDownloader & { calls: HfSource[]; finish: (err?: Error) => void } {
  const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
  const calls: HfSource[] = [];
  return {
    calls,
    download(source, signal) {
      calls.push(source);
      return new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
        signal?.addEventListener("abort", () => { pending.shift(); reject(new Error("stopped")); }, { once: true });
      });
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
  expect(lib.request("kokoro-en")).toBe(true);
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
  expect(argv.slice(0, 10)).toEqual(["uv", "run", "--no-project", "--no-config", "--quiet", "--with", HF_HUB_REQUIREMENT, "python", "-I", "-c"]);
  expect(HF_HUB_REQUIREMENT).toMatch(/^huggingface_hub==\d+\.\d+\.\d+$/);
  expect(argv[10]).not.toContain("org/name");
  expect(argv.slice(11)).toEqual(["org/name", "a/*.json", "b"]);
  expect(downloadArgv({ repo: "org/name", revision: SHA, include: ["b"] }).slice(11)).toEqual([`org/name@${SHA}`, "b"]);
});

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

test("newlyChosenModels: a newly chosen model plus the helpers; nothing for an unrelated save", () => {
  const prev = defaultSettings();
  const same = structuredClone(prev);
  same.voice.enabled = !prev.voice.enabled;
  same.voice.replyLanguage = "en";
  expect(newlyChosenModels(same, prev)).toEqual([]);

  const next = structuredClone(prev);
  next.voice.stt = "parakeet-tdt-0.6b-v3";
  next.voice.tts.languages["ru"] = "zonos3-mini";
  expect(newlyChosenModels(next, prev)).toEqual(["parakeet-tdt-0.6b-v3", "zonos3-mini", ...VOICE_HELPERS.map((h) => h.id)]);
});

test("newlyChosenModels: going back to a recommended model fetches it, though the choices read as Easy then", () => {
  const prev = defaultSettings();
  prev.voice.stt = "parakeet-tdt-0.6b-v3";
  prev.voice.tts.languages = { en: "kokoro-en", uk: "macos-say" };
  const next = defaultSettings();
  next.voice.tts.languages.uk = "pokka";
  expect(newlyChosenModels(next, prev)).toEqual(["whisper-large-v3-turbo", "pokka", ...VOICE_HELPERS.map((h) => h.id)]);
});

test("the models in use follow the mode; switching the mode downloads nothing by itself", () => {
  const manual = defaultSettings();
  manual.voice.mode = "manual";
  manual.voice.stt = "parakeet-tdt-0.6b-v3";
  manual.voice.tts.languages = { en: "zonos3-mini", uk: "macos-say" };
  manual.voice.listen = { uk: "parakeet-tdt-0.6b-v3-uk", pl: "whisper-large-v3-turbo" };
  expect(voiceModelsInUse(manual).sort()).toEqual(["macos-say", "parakeet-tdt-0.6b-v3", "parakeet-tdt-0.6b-v3-uk", "zonos3-mini"]);

  const easy = structuredClone(manual);
  easy.voice.mode = "easy";
  expect(voiceModelsInUse(easy).sort()).toEqual(["macos-say", "pokka", "whisper-large-v3-turbo"]);
  expect(newlyChosenModels(easy, manual)).toEqual([]);

  const ownEars = structuredClone(manual);
  ownEars.voice.listen = { uk: "whisper-large-v3-turbo" };
  expect(newlyChosenModels(ownEars, manual)).toEqual(["whisper-large-v3-turbo", ...VOICE_HELPERS.map((h) => h.id)]);
});

test("noLongerChosenModels: a model nothing uses after the change; none while a language still has it, or when only the mode changes", () => {
  const first = defaultSettings();
  first.voice.mode = "manual";
  first.voice.stt = "whisper-large-v3-turbo";
  first.voice.tts.languages = { en: "kokoro-en", uk: "pokka" };
  const picked = structuredClone(first);
  picked.voice.tts.languages.en = "zonos3-mini";
  picked.voice.stt = "parakeet-tdt-0.6b-v3";
  expect(noLongerChosenModels(picked, first).sort()).toEqual(["kokoro-en", "whisper-large-v3-turbo"]);

  const shared = structuredClone(picked);
  shared.voice.tts.languages.uk = "zonos3-mini";
  const oneLeft = structuredClone(shared);
  oneLeft.voice.tts.languages.en = "pokka";
  expect(noLongerChosenModels(oneLeft, shared)).toEqual([]);

  const easy = structuredClone(picked);
  easy.voice.mode = "easy";
  expect(noLongerChosenModels(easy, picked)).toEqual([]);
  const noMode = structuredClone(picked);
  delete noMode.voice.mode;
  expect(noLongerChosenModels(picked, noMode)).toEqual([]);

  const faster = structuredClone(picked);
  faster.voice.speed = "fast";
  expect(noLongerChosenModels(faster, picked)).toEqual([]);
});

function sharedWeights(repos: readonly string[], opts: { refs?: boolean } = {}): string {
  const hash = "ab".repeat(32);
  const blob = join(dir, "blobs", "ab", hash);
  mkdirSync(dirname(blob), { recursive: true });
  writeFileSync(join(dir, "blobs", ".huggingface-shared-blobs"), "1\n");
  writeFileSync(blob, "w".repeat(1000));
  for (const repo of repos) {
    fakeRepo(dir, repo);
    symlinkSync(join("..", "..", "blobs", "ab", hash), join(repoDir(dir, repo), "blobs", "etag"));
  }
  if (opts.refs !== false) writeFileSync(`${blob}.refs`, repos.map((r) => `models--${r.replace("/", "--")}/blobs/etag\n`).join(""));
  return blob;
}

test("deleting a model frees its weights in the shared store of the hub library, once no other model links to them", () => {
  const [kokoro, other] = ["mlx-community/Kokoro-82M-bf16", "someone/else"];
  const blob = sharedWeights([kokoro, other]);
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } });
  expect(lib.remove("kokoro-en")).toEqual({ ok: true });
  expect(existsSync(blob)).toBe(true);

  fakeRepo(dir, kokoro);
  symlinkSync(join("..", "..", "blobs", "ab", "ab".repeat(32)), join(repoDir(dir, kokoro), "blobs", "etag"));
  rmSync(repoDir(dir, other), { recursive: true });
  expect(lib.remove("kokoro-en")).toEqual({ ok: true });
  expect(existsSync(blob)).toBe(false);
  expect(existsSync(`${blob}.refs`)).toBe(false);
});

test("deleting a model keeps shared weights when nothing says who uses them, and never follows a link out of the store", () => {
  const kokoro = "mlx-community/Kokoro-82M-bf16";
  const blob = sharedWeights([kokoro], { refs: false });
  const outside = join(dir, "ab".repeat(32));
  writeFileSync(outside, "mine");
  writeFileSync(`${outside}.refs`, "");
  symlinkSync(outside, join(repoDir(dir, kokoro), "blobs", "elsewhere"));
  expect(new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).remove("kokoro-en")).toEqual({ ok: true });
  expect(existsSync(blob)).toBe(true);
  expect(existsSync(outside)).toBe(true);
});

test.each(["models--someone--else", "datasets--someone--else"])("deleting a model keeps weights that %s links to, though the store's own list has lost it", (folder) => {
  const kokoro = "mlx-community/Kokoro-82M-bf16";
  const blob = sharedWeights([kokoro]);
  const link = join(dir, folder, "blobs", "etag");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join("..", "..", "blobs", "ab", "ab".repeat(32)), link);
  expect(new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).remove("kokoro-en")).toEqual({ ok: true });
  expect(existsSync(blob)).toBe(true);
  expect(existsSync(link)).toBe(true);
});

test("deleting a model keeps shared weights while it cannot be told whether another model links to them", () => {
  const kokoro = "mlx-community/Kokoro-82M-bf16";
  const blob = sharedWeights([kokoro]);
  writeFileSync(join(dir, "models--no--folder"), "");
  writeFileSync(`${blob}.refs`, "models--no--folder/blobs/etag\n");
  expect(new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).remove("kokoro-en")).toEqual({ ok: true });
  expect(existsSync(blob)).toBe(true);
});

test("a download cut short by another choice goes on once the model is needed again; one that was not running is not started", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  await until(() => d.calls.length === 1);
  expect(lib.choicesChanged(["kokoro-en", "holos-uk"], [])).toEqual([]);
  expect(lib.state("kokoro-en")).toMatchObject({ state: "missing", isCutShort: true });
  expect(lib.state("holos-uk")).toEqual({ state: "missing", bytes: 0 });
  expect(lib.choicesChanged([], ["kokoro-en", "holos-uk"])).toEqual(["kokoro-en"]);
  await until(() => d.calls.length === 2);
  expect(lib.state("kokoro-en").state).toBe("downloading");
  expect(lib.state("holos-uk").state).toBe("missing");
  lib.stop("kokoro-en");
  expect(lib.state("kokoro-en")).toEqual({ state: "missing", bytes: 0 });
  await lib.close();
});

const LIBRARIES = "voice-libraries";

function fakeLibraries(ready = false) {
  const log: string[] = [];
  const f = {
    log,
    isReady: ready,
    fail: false,
    ready(voices: readonly string[]): Promise<boolean> {
      log.push(`check ${voices.join()}`);
      return Promise.resolve(f.isReady);
    },
    prepare(voices: readonly string[]): Promise<void> {
      log.push(`prepare ${voices.join()}`);
      return f.fail ? Promise.reject(new Error("no network")) : Promise.resolve();
    },
  };
  return f;
}

test("asking for a model also gets the voice libraries, after every queued model, for the voices on disk", async () => {
  const libraries = fakeLibraries();
  const lib = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: dir },
    libraries,
    downloader: {
      download(source) {
        libraries.log.push(source.repo);
        fakeRepo(dir, source.repo);
        return Promise.resolve();
      },
    },
  });
  lib.request("kokoro-en");
  lib.request("silero-vad");
  expect(lib.state(LIBRARIES).state).toBe("queued");
  await lib.settled();
  expect(libraries.log).toEqual(["mlx-community/Kokoro-82M-bf16", "mlx-community/silero-vad", "prepare kokoro-en"]);
  expect(lib.state(LIBRARIES).state).toBe("installed");
  lib.request("kokoro-en");
  await lib.settled();
  expect(libraries.log).toHaveLength(3);
});

test("models already on disk, libraries not: asking for the model gets the libraries; a voice that arrives later needs them again", async () => {
  fakeRepo(dir, "mlx-community/Kokoro-82M-bf16");
  const libraries = fakeLibraries();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, libraries, downloader: manualDownloader() });
  lib.request("kokoro-en");
  await lib.settled();
  expect(libraries.log).toEqual(["prepare kokoro-en"]);
  fakeRepo(dir, "mlx-community/ZONOS3-Mini");
  lib.request("zonos3-mini");
  await lib.settled();
  expect(libraries.log.at(-1)).toBe("prepare kokoro-en,zonos3-mini");
});

test("failed libraries say why, and asking again retries", async () => {
  const libraries = fakeLibraries();
  libraries.fail = true;
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, libraries, downloader: manualDownloader() });
  lib.request(LIBRARIES);
  await lib.settled();
  expect(lib.state(LIBRARIES)).toEqual({ state: "failed", bytes: 0, detail: "no network" });
  libraries.fail = false;
  lib.request(LIBRARIES);
  await lib.settled();
  expect(lib.state(LIBRARIES).state).toBe("installed");
});

test("libraries that arrived another way after a failure (voice was switched on) stop reading as failed", async () => {
  const libraries = fakeLibraries();
  libraries.fail = true;
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, libraries, downloader: manualDownloader() });
  lib.request(LIBRARIES);
  await lib.settled();
  libraries.isReady = true;
  expect(lib.state(LIBRARIES).state).toBe("failed");
  await until(() => lib.state(LIBRARIES).state === "installed");
});

test("asking again while the libraries install does not install them twice", async () => {
  const libraries = fakeLibraries();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, libraries, downloader: manualDownloader() });
  lib.request(LIBRARIES);
  expect(lib.state(LIBRARIES).state).toBe("downloading");
  lib.request(LIBRARIES);
  await lib.settled();
  expect(libraries.log).toEqual(["prepare "]);
});

test("after a restart the libraries are looked up once, not fetched; a no is looked up again later", async () => {
  let now = 1_000;
  const libraries = fakeLibraries();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, libraries, downloader: manualDownloader(), now: () => now });
  expect(lib.states()[LIBRARIES]?.state).toBe("queued");
  await until(() => lib.state(LIBRARIES).state === "missing");
  expect(libraries.log).toEqual(["check "]);
  libraries.isReady = true;
  now += RECHECK_LIBRARIES_MS;
  lib.state(LIBRARIES);
  await until(() => lib.state(LIBRARIES).state === "installed");
  expect(libraries.log).toEqual(["check ", "check "]);
});

test("without the libraries port nothing about them is listed or accepted", () => {
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: manualDownloader() });
  expect(lib.helpers().map((h) => h.id)).not.toContain(LIBRARIES);
  expect(lib.states()[LIBRARIES]).toBeUndefined();
  expect(lib.request(LIBRARIES)).toBe(false);
});

test("the worker fetches and loads the same version of a fixed model as Settings", () => {
  const worker = readFileSync(join(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py"), "utf8");
  const fixed = VOICE_MODELS.filter((m) => m.source?.revision !== undefined);
  expect(fixed.map((m) => m.id)).toContain("engine-parakeet");
  for (const m of fixed) {
    expect(m.source!.revision).toMatch(/^(?!0+$)[0-9a-f]{40}$/);
    expect(worker).toContain(`revision="${m.source!.revision}"`);
  }
});

test("uvLibraries runs the worker's own script: --prepare may use the network, --check may not", async () => {
  const env = { PATH: "/usr/bin:/bin", HOME: dir, OPENAI_API_KEY: "sk-test-not-a-key" };
  const argv = (): string[] => readFileSync(join(dir, "argv.txt"), "utf8").trim().split("\n");
  const ok = uvLibraries(env, "/w/voice_worker.py", fakeUv(0));
  await ok.prepare(["holos-uk"]);
  expect(argv()).toEqual(["run", "--quiet", "--script", "/w/voice_worker.py", "--prepare", "holos-uk"]);
  expect(readFileSync(join(dir, "env.txt"), "utf8")).not.toContain("OPENAI_API_KEY");
  expect(await ok.ready(["holos-uk"])).toBe(true);
  expect(argv()).toEqual(["run", "--quiet", "--offline", "--script", "/w/voice_worker.py", "--check", "holos-uk"]);
  const bad = uvLibraries(env, "/w/voice_worker.py", fakeUv(2));
  expect(await bad.ready([])).toBe(false);
  await expect(bad.prepare([])).rejects.toThrow("exit 2");
});

test("fetching a fixed model's new version frees the space of the old one", async () => {
  const model = VOICE_MODELS.find((m) => m.source?.revision !== undefined)!;
  const at = repoDir(dir, model.source!.repo);
  const old = join(at, "snapshots", "b".repeat(40));
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "model.safetensors"), "old");
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  expect(lib.state(model.id).state).toBe("missing");
  lib.request(model.id);
  await until(() => d.calls.length === 1);
  expect(existsSync(old)).toBe(false);
  expect(d.calls[0]?.revision).toBe(model.source!.revision!);
  lib.stop(model.id);
  await lib.settled();
});

test("stop: a running download ends and reads as missing, not failed; the next one starts; asking again fetches it again", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  lib.request("pokka");
  await until(() => d.calls.length === 1);
  expect(lib.stop("kokoro-en")).toBe(true);
  expect(lib.state("kokoro-en").state).toBe("missing");
  lib.request("kokoro-en");
  expect(lib.state("kokoro-en").state).toBe("queued");
  await until(() => d.calls.length === 2);
  expect(lib.state("pokka").state).toBe("downloading");
  d.finish(new Error("no network"));
  await until(() => d.calls.length === 3);
  expect(d.calls[2]?.repo).toBe("mlx-community/Kokoro-82M-bf16");
  lib.stop("kokoro-en");
  await lib.settled();
  expect(lib.state("kokoro-en")).toEqual({ state: "missing", bytes: 0 });
});

test("stop: a waiting model leaves the queue; an idle one is left alone; an unknown id is refused", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  lib.request("pokka");
  await until(() => d.calls.length === 1);
  expect(lib.stop("pokka")).toBe(true);
  expect(lib.state("pokka").state).toBe("missing");
  expect(lib.stop("qwen3-tts-ru")).toBe(true);
  expect(lib.stop("nope")).toBe(false);
  expect(lib.state("kokoro-en").state).toBe("downloading");
  lib.stop("kokoro-en");
  await lib.settled();
  expect(d.calls).toHaveLength(1);
});

function hubLikeDownloader(): VoiceModelDownloader & { runs: number; finish: () => void } {
  let finish = (): void => undefined;
  const d = {
    runs: 0,
    finish: () => finish(),
    download(source: HfSource, signal?: AbortSignal): Promise<void> {
      d.runs += 1;
      const at = repoDir(dir, source.repo);
      for (const sub of ["blobs", "refs", `snapshots/${SHA}/voices`]) mkdirSync(join(at, sub), { recursive: true });
      writeFileSync(join(at, "refs", "main"), SHA);
      writeFileSync(join(at, "snapshots", SHA, "voices", "small.safetensors"), "v");
      const part = join(at, "blobs", `big.${d.runs}.incomplete`);
      writeFileSync(part, "x".repeat(100));
      return new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
        finish = () => {
          renameSync(part, join(at, "blobs", "big"));
          putFiles(source.repo, SHA, requiredFiles(source.repo));
          resolve();
        };
      });
    },
  };
  return d;
}

test("a stopped download never reads as installed, leaves no part files, and downloading again succeeds", async () => {
  const d = hubLikeDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  await until(() => d.runs === 1);
  lib.stop("kokoro-en");
  await lib.settled();
  expect(lib.state("kokoro-en")).toEqual({ state: "missing", bytes: 0 });
  expect(new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).absent(["kokoro-en"])).toEqual(["kokoro-en"]);
  lib.request("kokoro-en");
  await until(() => d.runs === 2);
  d.finish();
  await lib.settled();
  expect(lib.state("kokoro-en")).toEqual({ state: "installed", bytes: 100 });
  expect(lib.absent(["kokoro-en"])).toEqual([]);
});

test("part files of a download that died with the daemon do not spoil the next one", async () => {
  const d = hubLikeDownloader();
  const first = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  first.request("kokoro-en");
  await until(() => d.runs === 1);
  const next = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  next.request("kokoro-en");
  await until(() => d.runs === 2);
  d.finish();
  await next.settled();
  expect(next.state("kokoro-en").state).toBe("installed");
  await first.close();
});

test("fresh part files left by another program do not spoil a download that succeeds", async () => {
  const d = hubLikeDownloader();
  fakeRepo(dir, "mlx-community/Kokoro-82M-bf16", { incomplete: true });
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  await until(() => d.runs === 1);
  d.finish();
  await lib.settled();
  expect(lib.state("kokoro-en").state).toBe("installed");
});

test("deleting right after Stop is accepted, and nothing is left once the download has ended", async () => {
  const d = hubLikeDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  await until(() => d.runs === 1);
  expect(lib.remove("kokoro-en")).toEqual({ ok: false, error: "busy" });
  lib.stop("kokoro-en");
  expect(lib.remove("kokoro-en")).toEqual({ ok: true });
  await lib.settled();
  expect(existsSync(repoDir(dir, "mlx-community/Kokoro-82M-bf16"))).toBe(false);
});

test("close stops the running download and forgets the waiting ones", async () => {
  const d = hubLikeDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  lib.request("kokoro-en");
  lib.request("pokka");
  await until(() => d.runs === 1);
  await lib.close();
  expect(lib.request("kokoro-en")).toBe(false);
  expect(d.runs).toBe(1);
  expect(lib.state("pokka").state).toBe("missing");
});

test("stopping the only model does not go on to fetch the voice libraries", async () => {
  const d = manualDownloader();
  let prepared = 0;
  const lib = new VoiceModelLibrary({
    env: { HF_HUB_CACHE: dir },
    downloader: d,
    libraries: { ready: () => Promise.resolve(false), prepare: () => { prepared += 1; return Promise.resolve(); } },
  });
  lib.request("kokoro-en");
  await until(() => d.calls.length === 1);
  lib.stop("kokoro-en");
  await lib.settled();
  expect(prepared).toBe(0);
});

test("stop ends the real download process and everything it started", async () => {
  const uv = join(dir, "uv");
  const child = join(dir, "child.pid");
  writeFileSync(uv, `#!/bin/sh\nsleep 60 &\necho $! > "${child}.new"\nmv "${child}.new" "${child}"\nwait\n`);
  chmodSync(uv, 0o755);
  const stopper = new AbortController();
  const run = uvDownloader({ PATH: process.env["PATH"] }, uv).download({ repo: "org/slow" }, stopper.signal);
  run.catch(() => undefined);
  await until(() => existsSync(child));
  const pid = Number(readFileSync(child, "utf8"));
  stopper.abort();
  await expect(run).rejects.toThrow("download failed");
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
});

test("absent lists the models whose files are not all here; usedBytes adds up models and helpers, partial ones too", () => {
  fakeRepo(dir, "mlx-community/Kokoro-82M-bf16");
  fakeRepo(dir, "mlx-community/silero-vad", { incomplete: true });
  fakeRepo(dir, "someone/else");
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } });
  expect(lib.absent(["kokoro-en", "silero-vad", "whisper-large-v3-turbo", "macos-say"])).toEqual(["silero-vad", "whisper-large-v3-turbo"]);
  expect(lib.usedBytes()).toBe(2500);
});

test("a cloud service that listens or speaks needs no local models for it; one that is not connected or not known changes nothing", () => {
  const s = defaultSettings();
  const helpers = VOICE_HELPERS.map((h) => h.id);
  const cloud = (over: object) => ({ ...s, voice: { ...s.voice, mode: "cloud" as const, cloud: { services: ["custom"], ...over } } });
  const hear = { service: "custom" };
  const speak = { service: "custom", voice: "a", name: "A" };
  expect([...voiceModelsInUse(cloud({ hear, speak })), ...helpers]).toEqual(helpers);
  expect(voiceModelsInUse(cloud({ hear }))).not.toContain(s.voice.stt);
  expect(voiceModelsInUse(cloud({ hear }))).toContain("pokka");
  expect(voiceModelsInUse(cloud({ speak }))).toEqual([s.voice.stt]);
  const kept = { ...cloud({ hear, speak, localLanguages: ["uk", "pl"] }) };
  kept.voice.tts = { default: "macos-say", languages: { en: "pokka", uk: "holos-uk" } };
  expect(voiceModelsInUse(kept)).toEqual(["holos-uk"]);
  const local = voiceModelsInUse(cloud({}));
  expect(local).toContain(s.voice.stt);
  expect(voiceModelsInUse(cloud({ hear, speak, services: [] }))).toEqual(local);
  expect(voiceModelsInUse(cloud({ hear: { service: "nobody" }, services: ["nobody"] }))).toEqual(local);
  expect(voiceModelsInUse({ ...cloud({ hear, speak }), voice: { ...cloud({ hear, speak }).voice, mode: "manual" } })).toEqual(local);
});

test("parts of a download that was cut off are dropped at start, unless the model is chosen, still downloading or not Engine's", () => {
  const ids = ["forgotten", "chosen", "fresh", "foreign", "whole"] as const;
  const models = VOICE_MODELS.filter((m) => m.source).slice(0, ids.length);
  const repoOf = Object.fromEntries(ids.map((id, i) => [id, models[i]!.source!.repo])) as Record<(typeof ids)[number], string>;
  const part = (id: (typeof ids)[number]): string => join(repoDir(dir, repoOf[id]), "blobs", "bbb.incomplete");
  const long = new Date(Date.now() - 60 * 60 * 1000);
  for (const id of ids) {
    fakeRepo(dir, repoOf[id], { incomplete: id !== "whole" });
    if (id !== "foreign" && id !== "whole") writeFileSync(join(repoDir(dir, repoOf[id]), ".engine-unfinished"), "");
    if (id !== "fresh" && id !== "whole") utimesSync(part(id), long, long);
  }
  new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).dropForgottenParts([models[1]!.id]);
  expect(ids.filter((id) => existsSync(part(id)))).toEqual(["chosen", "fresh", "foreign"]);
  expect(ids.filter((id) => existsSync(join(repoDir(dir, repoOf[id]), "blobs", "aaa")))).toEqual([...ids]);
});

test("parts of a voice that is no longer offered are dropped at start even when it is chosen: no download can finish it", () => {
  const { repo } = VOICE_MODELS.find((m) => m.id === "holos-uk")!.source!;
  fakeRepo(dir, repo, { incomplete: true });
  const at = repoDir(dir, repo);
  writeFileSync(join(at, ".engine-unfinished"), "");
  const long = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(join(at, "blobs", "bbb.incomplete"), long, long);
  new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir } }).dropForgottenParts(["holos-uk"]);
  expect(existsSync(join(at, "blobs", "bbb.incomplete"))).toBe(false);
});

test("a voice Engine no longer offers is not downloaded, and one that is already on the disk keeps working", async () => {
  const d = manualDownloader();
  const lib = new VoiceModelLibrary({ env: { HF_HUB_CACHE: dir }, downloader: d });
  expect([lib.isOffered("holos-uk"), lib.request("holos-uk"), lib.state("holos-uk").state]).toEqual([false, false, "missing"]);
  const { repo, include = [] } = VOICE_MODELS.find((m) => m.id === "holos-uk")!.source!;
  fakeRepo(dir, repo, { files: false });
  putFiles(repo, SHA, include);
  expect([lib.isOffered("holos-uk"), lib.request("holos-uk"), lib.state("holos-uk").state]).toEqual([true, true, "installed"]);
  expect(d.calls).toEqual([]);
  await lib.close();
});
