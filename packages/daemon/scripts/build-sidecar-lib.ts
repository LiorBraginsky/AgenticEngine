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

export const SIDECAR_NAME = "agentic-daemon";

/** onnxruntime-web files the daemon loads at runtime (numThreads = 1, wasm backend). */
export const ORT_WASM_FILES = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"] as const;

/** The voice worker script (packages/voice-worker), bundled as a resource. */
export const VOICE_WORKER_SCRIPT = "voice_worker.py";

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
): { dir: string; binary: string; ortDir: string; voiceDir: string } {
  const dir = join(srcTauriDir, "target", "sidecar");
  return {
    dir,
    binary: join(dir, `${SIDECAR_NAME}-${triple}`),
    ortDir: join(dir, "ort-wasm"),
    voiceDir: join(dir, "voice-worker"),
  };
}
