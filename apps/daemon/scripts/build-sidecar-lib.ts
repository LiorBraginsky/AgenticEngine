/**
 * Pure helpers for build-sidecar.ts: which Bun compile target matches the Rust host triple, and
 * where the Tauri shell expects the sidecar. Kept apart from the script so they are testable.
 *
 * Tauri's `bundle.externalBin: ["target/sidecar/agentic-daemon"]` needs a file named
 * `target/sidecar/agentic-daemon-<rust target triple>` at build time and installs it as
 * `Contents/MacOS/agentic-daemon` next to the app's own executable. Staged under `target/`
 * because it is a build output: git and ESLint already ignore `src-tauri/target`.
 */
import { join } from "node:path";
import { z } from "zod";
import releaseJson from "./model-server-release.json";

export const SIDECAR_NAME = "agentic-daemon";

/** onnxruntime-web files the daemon loads at runtime (numThreads = 1, wasm backend). */
export const ORT_WASM_FILES = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"] as const;

/** The voice worker script (packages/voice-worker), bundled as a resource. */
export const VOICE_WORKER_SCRIPT = "voice_worker.py";

/**
 * uv (Astral, MIT/Apache-2.0), bundled so voice works on a Mac without Homebrew: the voice worker
 * runs as `uv run --script`. Pinned release; the archive's SHA-256 is checked before it is used.
 */
export const UV_VERSION = "0.14.0";
const UV_SHA256: Record<string, string> = {
  "aarch64-apple-darwin": "9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1",
  "x86_64-apple-darwin": "07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45",
};

/** Where the pinned uv for a triple comes from and what its archive must hash to; null off macOS. */
export function uvReleaseFor(triple: string): { url: string; sha256: string; dir: string } | null {
  const sha256 = UV_SHA256[triple];
  if (sha256 === undefined) return null;
  const dir = `uv-${triple}`;
  return { url: `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${dir}.tar.gz`, sha256, dir };
}

/**
 * Engine's own local model server, bundled so local models run without another app. The pinned
 * release (URL, SHA-256, which files to keep) is data: model-server-release.json.
 */
const MODEL_SERVER = z
  .object({
    build: z.string(),
    program: z.string(),
    dir: z.string(),
    triples: z.record(z.string(), z.object({ url: z.string().url(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
    keep: z.array(z.string()).min(1),
  })
  .parse(releaseJson);

export const MODEL_SERVER_BUILD = MODEL_SERVER.build;
export const MODEL_SERVER_PROGRAM = MODEL_SERVER.program;

export function modelServerReleaseFor(triple: string): { url: string; sha256: string; dir: string } | null {
  const r = MODEL_SERVER.triples[triple];
  return r === undefined ? null : { url: r.url, sha256: r.sha256, dir: MODEL_SERVER.dir };
}

/** The files of the release the server needs; the other tools and the extra link names stay out. */
export function modelServerFilesToKeep(names: readonly string[]): string[] {
  const keep = MODEL_SERVER.keep.map((k) => new RegExp(k));
  return names.filter((n) => keep.some((k) => k.test(n))).sort();
}

const BUN_TARGETS: Record<string, string> = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
};

/** The `host:` line of `rustc -vV`. */
export function parseRustHostTriple(rustcVv: string): string | null {
  const m = /^host:\s*(\S+)\s*$/m.exec(rustcVv);
  return m?.[1] ?? null;
}

/** The `bun build --compile --target` for a Rust triple; null for a platform we do not ship. */
export function bunTargetFor(triple: string): string | null {
  return BUN_TARGETS[triple] ?? null;
}

/** Paths inside apps/overlay/src-tauri that tauri.bundle.conf.json points at. */
export function sidecarPaths(
  srcTauriDir: string,
  triple: string,
): { dir: string; binary: string; ortDir: string; voiceDir: string; binDir: string; modelServerDir: string } {
  const dir = join(srcTauriDir, "target", "sidecar");
  return {
    dir,
    binary: join(dir, `${SIDECAR_NAME}-${triple}`),
    ortDir: join(dir, "ort-wasm"),
    voiceDir: join(dir, "voice-worker"),
    /** Helper programs the daemon finds on its PATH (uv); the shell puts this folder first. */
    binDir: join(dir, "bin"),
    /** The local model server with its libraries, kept together (they find each other by @loader_path). */
    modelServerDir: join(dir, "model-server"),
  };
}
