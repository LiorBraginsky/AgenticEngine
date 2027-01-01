import { basename, dirname, join, relative } from "node:path";
import { ensureDir, listFolder, pathExists, readText, removeFolder, writeFileAtomic } from "@agentic/kernel";
import { z } from "zod";
import releaseJson from "./model-server-release.json";

export const SIDECAR_NAME = "Engine Core";

export const ORT_WASM_FILES = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"] as const;

export const VOICE_WORKER_SCRIPT = "voice_worker.py";
export const VOICE_WORKER_FILES = [VOICE_WORKER_SCRIPT, `${VOICE_WORKER_SCRIPT}.lock`] as const;
export const VOICE_SAMPLES_DIR = "samples";

export const UV_VERSION = "0.14.0";
const UV_SHA256: Record<string, string> = {
  "aarch64-apple-darwin": "9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1",
  "x86_64-apple-darwin": "07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45",
};

export function uvReleaseFor(triple: string): { url: string; sha256: string; dir: string } | null {
  const sha256 = UV_SHA256[triple];
  if (sha256 === undefined) return null;
  const dir = `uv-${triple}`;
  return { url: `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${dir}.tar.gz`, sha256, dir };
}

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

export function parseRustHostTriple(rustcVv: string): string | null {
  const m = /^host:\s*(\S+)\s*$/m.exec(rustcVv);
  return m?.[1] ?? null;
}

export function bunTargetFor(triple: string): string | null {
  return BUN_TARGETS[triple] ?? null;
}

export const MAC_HELPERS = [
  { crate: "screen-helper", file: "Engine Screen" },
  { crate: "mac-control", file: "Engine Control" },
] as const;

export function sidecarPaths(
  srcTauriDir: string,
  triple: string,
): { dir: string; binary: string; ortDir: string; voiceDir: string; binDir: string; modelServerDir: string; macHelpersDir: string } {
  const dir = join(srcTauriDir, "target", "sidecar");
  return {
    dir,
    binary: join(dir, `${SIDECAR_NAME}-${triple}`),
    ortDir: join(dir, "ort-wasm"),
    voiceDir: join(dir, "voice-worker"),
    binDir: join(dir, "bin"),
    modelServerDir: join(dir, "model-server"),
    macHelpersDir: join(dir, "mac-helpers"),
  };
}

type Env = Readonly<Record<string, string | undefined>>;
export interface BuildPlace {
  home: string;
  repo: string;
}

const BETWEEN_FLAGS = "\x1f";
const PINNED_DOWNLOADS = ["Contents/Resources/bin", "Contents/Resources/model-server"];

export function withoutBuildPaths(env: Env, { home, repo }: BuildPlace): Record<string, string | undefined> {
  const given = env["CARGO_ENCODED_RUSTFLAGS"]?.split(BETWEEN_FLAGS) ?? env["RUSTFLAGS"]?.split(" ") ?? [];
  const flags = [...given.filter((f) => f !== ""), `--remap-path-prefix=${home}=~`, `--remap-path-prefix=${repo}=engine`];
  return { ...env, CARGO_ENCODED_RUSTFLAGS: flags.join(BETWEEN_FLAGS) };
}

function filesUnder(dir: string): string[] {
  return listFolder(dir).flatMap(({ name, kind }) => (kind === "folder" ? filesUnder(join(dir, name)) : kind === "file" ? [join(dir, name)] : []));
}

export function filesWithBuildPaths(app: string, { home, repo }: BuildPlace): string[] {
  return filesUnder(app)
    .filter((file) => !PINNED_DOWNLOADS.some((dir) => file.startsWith(`${join(app, dir)}/`)))
    .filter((file) => {
      const text = readText(file);
      return text.includes(`${home}/`) || text.includes(`${repo}/`);
    })
    .map((file) => relative(app, file))
    .sort();
}

const LICENCE_FILE = /licen[cs]e|^(?:notice|credits)(?:\.|$)/i;
const WITH_LICENCES = ["apps/overlay/src", "packages/voice-worker"];
export const LICENCES_DIR = "target/licenses";
export const LICENCES_IN_APP = "Contents/Resources/licenses";

export function licenceFiles(repo: string): string[] {
  const inside = WITH_LICENCES.flatMap((dir) => filesUnder(join(repo, dir))).filter((file) => LICENCE_FILE.test(basename(file)) && !/\.(?:ts|css)$/.test(file));
  return ["LICENSE", "NOTICE", ...inside.map((file) => relative(repo, file)).sort()];
}

export function gatherLicences(repo: string, srcTauri: string): void {
  const to = join(srcTauri, LICENCES_DIR);
  removeFolder(to);
  for (const file of licenceFiles(repo)) {
    ensureDir(dirname(join(to, file)));
    writeFileAtomic(join(to, file), readText(join(repo, file)), { mode: 0o644, temp: "fixed" });
  }
}

export function licencesMissingIn(app: string, repo: string): string[] {
  return licenceFiles(repo).filter((file) => {
    const carried = join(app, LICENCES_IN_APP, file);
    return !pathExists(carried) || readText(carried) !== readText(join(repo, file));
  });
}
