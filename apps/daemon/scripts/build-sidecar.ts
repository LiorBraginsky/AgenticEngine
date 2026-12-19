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
 * 4. on Apple Silicon, the pinned local model server and its libraries into …/target/sidecar/model-server/.
 * The root `bun run build:app` runs this, then `tauri build` with tauri.bundle.conf.json.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tempDir } from "@agentic/kernel";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL_SERVER_BUILD, ORT_WASM_FILES, UV_VERSION, VOICE_WORKER_SCRIPT, bunTargetFor, modelServerFilesToKeep, modelServerReleaseFor, parseRustHostTriple, sidecarPaths, uvReleaseFor } from "./build-sidecar-lib.js";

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

/** A pinned release archive, fetched once into target/ and checked by SHA-256 on every build. */
/**
 * A pinned release archive in src-tauri/target. Bytes are checked against the SHA-256 before they
 * are written, and a cached copy is checked again on every build: nothing unchecked is unpacked.
 */
async function pinnedArchive(what: string, url: string, sha256: string, file: string): Promise<string> {
  const archive = join(srcTauri, "target", file);
  const digest = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
  let cached: Uint8Array | null = null;
  try {
    cached = readFileSync(archive);
  } catch {
    cached = null;
  }
  if (cached !== null && digest(cached) === sha256) return archive;
  if (cached !== null) rmSync(archive, { force: true });
  console.log(`[build-sidecar] fetching ${what}`);
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`[build-sidecar] ${what} download failed: HTTP ${res.status}`);
    process.exit(1);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = digest(bytes);
  if (got !== sha256) {
    console.error(`[build-sidecar] ${what} archive SHA-256 mismatch (got ${got}); nothing written, nothing bundled`);
    process.exit(1);
  }
  writeFileSync(archive, bytes);
  return archive;
}

mkdirSync(out.binDir, { recursive: true });
const uv = uvReleaseFor(triple);
if (uv !== null) {
  const archive = await pinnedArchive(`uv ${UV_VERSION}`, uv.url, uv.sha256, `${uv.dir}-${UV_VERSION}.tar.gz`);
  run(["tar", "-xzf", archive, "-C", out.binDir, "--strip-components=1", `${uv.dir}/uv`]);
  if (process.platform === "darwin") run(["codesign", "--force", "--sign", "-", join(out.binDir, "uv")]);
  console.log(`[build-sidecar] ${out.binDir}/uv (${UV_VERSION})`);
}

mkdirSync(out.modelServerDir, { recursive: true });
const server = modelServerReleaseFor(triple);
if (server !== null) {
  const archive = await pinnedArchive(`model server ${MODEL_SERVER_BUILD}`, server.url, server.sha256, `${server.dir}-${triple}.tar.gz`);
  const unpacked = mkdtempSync(join(tempDir(), "model-server-"));
  try {
    run(["tar", "-xzf", archive, "-C", unpacked]);
    const from = join(unpacked, server.dir);
    // copyFileSync follows links: each library lands under the name the server loads.
    for (const f of modelServerFilesToKeep(readdirSync(from))) copyFileSync(join(from, f), join(out.modelServerDir, f));
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
  if (process.platform === "darwin") {
    for (const f of readdirSync(out.modelServerDir).filter((n) => n !== "LICENSE")) run(["codesign", "--force", "--sign", "-", join(out.modelServerDir, f)]);
  }
  console.log(`[build-sidecar] ${out.modelServerDir}/ (${MODEL_SERVER_BUILD})`);
}

console.log(`[build-sidecar] ${out.binary}`);
console.log(`[build-sidecar] ${out.ortDir}/ (${ORT_WASM_FILES.join(", ")})`);
console.log(`[build-sidecar] ${out.voiceDir}/${VOICE_WORKER_SCRIPT}`);
