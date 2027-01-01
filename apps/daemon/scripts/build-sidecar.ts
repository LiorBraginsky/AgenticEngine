import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tempDir } from "@agentic/kernel";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAC_HELPERS, MODEL_SERVER_BUILD, ORT_WASM_FILES, UV_VERSION, VOICE_SAMPLES_DIR, VOICE_WORKER_FILES, bunTargetFor, modelServerFilesToKeep, modelServerReleaseFor, parseRustHostTriple, sidecarPaths, uvReleaseFor } from "./build-sidecar-lib.js";
import { withoutBuildPaths } from "./build-paths.js";

const daemonDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcTauri = resolve(daemonDir, "../../apps/overlay/src-tauri");

function run(cmd: string[], cwd = daemonDir, env: Record<string, string | undefined> = process.env): string {
  const p = Bun.spawnSync(cmd, { cwd, env, stdout: "pipe", stderr: "inherit" });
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
run([
  "bun", "build", "--compile", `--target=${target}`,
  "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
  "src/index.ts", "--outfile", out.binary,
]);
if (triple.endsWith("apple-darwin") && process.platform === "darwin") {
  run(["codesign", "--force", "--sign", "-", out.binary]);
}

const ortDist = dirname(fileURLToPath(import.meta.resolve("onnxruntime-web")));
for (const f of ORT_WASM_FILES) copyFileSync(join(ortDist, f), join(out.ortDir, f));

mkdirSync(out.voiceDir, { recursive: true });
for (const f of VOICE_WORKER_FILES) copyFileSync(resolve(daemonDir, "../../packages/voice-worker", f), join(out.voiceDir, f));
cpSync(resolve(daemonDir, "../../packages/voice-worker", VOICE_SAMPLES_DIR), join(out.voiceDir, VOICE_SAMPLES_DIR), { recursive: true });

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
    for (const f of modelServerFilesToKeep(readdirSync(from))) copyFileSync(join(from, f), join(out.modelServerDir, f));
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
  if (process.platform === "darwin") {
    for (const f of readdirSync(out.modelServerDir).filter((n) => n !== "LICENSE")) run(["codesign", "--force", "--sign", "-", join(out.modelServerDir, f)]);
  }
  console.log(`[build-sidecar] ${out.modelServerDir}/ (${MODEL_SERVER_BUILD})`);
}

mkdirSync(out.macHelpersDir, { recursive: true });
if (triple.endsWith("apple-darwin") && process.platform === "darwin") {
  const built = join(srcTauri, "target", "mac-helpers");
  console.log(`[build-sidecar] compiling ${MAC_HELPERS.map((h) => h.crate).join(", ")}`);
  run(["cargo", "build", "--release", "--locked", "--target-dir", built], resolve(daemonDir, "../../packages/mac-helpers"), withoutBuildPaths(process.env, { home: homedir(), repo: resolve(daemonDir, "../..") }));
  for (const { crate, file } of MAC_HELPERS) {
    copyFileSync(join(built, "release", crate), join(out.macHelpersDir, file));
    run(["codesign", "--force", "--sign", "-", join(out.macHelpersDir, file)]);
  }
}

console.log(`[build-sidecar] ${out.binary}`);
console.log(`[build-sidecar] ${out.ortDir}/ (${ORT_WASM_FILES.join(", ")})`);
console.log(`[build-sidecar] ${out.voiceDir}/{${VOICE_WORKER_FILES.join(",")}}`);
