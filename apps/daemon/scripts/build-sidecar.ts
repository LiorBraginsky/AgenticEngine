/**
 * Build the daemon as a single executable for the Mac app (Tauri sidecar).
 *
 *   bun run --cwd apps/daemon build:sidecar
 *
 * 1. `bun build --compile` src/index.ts for the Rust host triple into
 *    apps/overlay/src-tauri/target/sidecar/agentic-daemon-<triple>;
 * 2. copy packages/voice-worker/voice_worker.py to …/target/sidecar/voice-worker/, and the two
 *    onnxruntime-web runtime files to apps/overlay/src-tauri/target/sidecar/ort-wasm/
 *    (a compiled binary has no node_modules; the shell passes their bundled path in
 *    AGENTIC_ORT_WASM_DIR).
 * 3. on macOS, the pinned uv (checked by SHA-256) into …/target/sidecar/bin/, so voice runs on a
 *    Mac without Homebrew; the archive is kept in target/ so a rebuild does not fetch it again.
 * The root `bun run build:app` runs this, then `tauri build` with tauri.bundle.conf.json.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ORT_WASM_FILES, UV_VERSION, VOICE_WORKER_SCRIPT, bunTargetFor, parseRustHostTriple, sidecarPaths, uvReleaseFor } from "./build-sidecar-lib.js";

const daemonDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcTauri = resolve(daemonDir, "../../apps/overlay/src-tauri");

function run(cmd: string[], cwd = daemonDir): string {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "inherit" });
  if (p.exitCode !== 0) {
    console.error(`[build-sidecar] failed: ${cmd.join(" ")}`);
    process.exit(p.exitCode ?? 1);
  }
  return p.stdout.toString();
}

const triple = parseRustHostTriple(run(["rustc", "-vV"]));
if (triple === null) {
  console.error("[build-sidecar] could not read the host triple from `rustc -vV`");
  process.exit(1);
}
const target = bunTargetFor(triple);
if (target === null) {
  console.error(`[build-sidecar] no Bun compile target for ${triple}`);
  process.exit(1);
}

const out = sidecarPaths(srcTauri, triple);
rmSync(out.dir, { recursive: true, force: true });
mkdirSync(out.ortDir, { recursive: true });

console.log(`[build-sidecar] compiling the daemon for ${triple} (${target})`);
// No .env / bunfig.toml autoload: the packaged daemon reads keys from the Keychain only and must
// not pick up a .env or a bunfig `preload` from whatever directory it starts in.
run([
  "bun", "build", "--compile", `--target=${target}`,
  "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
  "src/index.ts", "--outfile", out.binary,
]);
// Apple Silicon kills an unsigned or badly signed binary at launch. Re-sign ad hoc so the
// unsigned .app runs locally whatever Bun left on it (no identity, no secrets).
if (triple.endsWith("apple-darwin") && process.platform === "darwin") {
  run(["codesign", "--force", "--sign", "-", out.binary]);
}

const ortDist = dirname(fileURLToPath(import.meta.resolve("onnxruntime-web")));
for (const f of ORT_WASM_FILES) copyFileSync(join(ortDist, f), join(out.ortDir, f));

// The voice worker is a Python script run with `uv run --script`; the shell passes its bundled
// path in AGENTIC_VOICE_WORKER_SCRIPT (worker-host.ts).
mkdirSync(out.voiceDir, { recursive: true });
copyFileSync(resolve(daemonDir, "../../packages/voice-worker", VOICE_WORKER_SCRIPT), join(out.voiceDir, VOICE_WORKER_SCRIPT));

mkdirSync(out.binDir, { recursive: true });
const uv = uvReleaseFor(triple);
if (uv !== null) {
  const archive = join(srcTauri, "target", `${uv.dir}-${UV_VERSION}.tar.gz`);
  if (!existsSync(archive)) {
    console.log(`[build-sidecar] fetching uv ${UV_VERSION}`);
    const res = await fetch(uv.url);
    if (!res.ok) {
      console.error(`[build-sidecar] uv download failed: HTTP ${res.status}`);
      process.exit(1);
    }
    writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  }
  const got = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (got !== uv.sha256) {
    rmSync(archive, { force: true });
    console.error(`[build-sidecar] uv archive SHA-256 mismatch (got ${got}); removed it, nothing bundled`);
    process.exit(1);
  }
  run(["tar", "-xzf", archive, "-C", out.binDir, "--strip-components=1", `${uv.dir}/uv`]);
  if (process.platform === "darwin") run(["codesign", "--force", "--sign", "-", join(out.binDir, "uv")]);
  console.log(`[build-sidecar] ${out.binDir}/uv (${UV_VERSION})`);
}

console.log(`[build-sidecar] ${out.binary}`);
console.log(`[build-sidecar] ${out.ortDir}/ (${ORT_WASM_FILES.join(", ")})`);
console.log(`[build-sidecar] ${out.voiceDir}/${VOICE_WORKER_SCRIPT}`);
