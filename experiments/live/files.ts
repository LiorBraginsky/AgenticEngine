import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { downloadToFile, resolveDataDir } from "@agentic/kernel";
import release from "../../apps/daemon/scripts/model-server-release.json";

const REPO = "https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main";
export const WEIGHTS = {
  model: { file: "gemma-4-E4B-it-Q4_0.gguf", bytes: 4590807392, sha256: "a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2" },
  ears: { file: "mmproj-gemma-4-E4B-it-BF16.gguf", bytes: 991552288, sha256: "fc1c6a1b566041bf41268b388bf59f0431ab86b3f4a7e34e996c0b4772509e37" },
} as const;

export const LAB_DIR = join(homedir(), ".cache", "engine-live");

type Say = (what: string) => void;

async function weight(which: keyof typeof WEIGHTS, say: Say): Promise<string> {
  const w = WEIGHTS[which];
  const own = join(LAB_DIR, w.file);
  const engines = join(resolveDataDir(), "models", "engine", w.file);
  for (const path of [process.env[`LIVE_${which.toUpperCase()}`], engines, own]) if (path && existsSync(path)) return path;
  say(`Downloading ${w.file} (${(w.bytes / 1e9).toFixed(1)} GB, once)`);
  let last = -1;
  await downloadToFile(`${REPO}/${w.file}`, own, {
    bytes: w.bytes,
    sha256: w.sha256,
    onProgress: (done) => {
      const percent = Math.floor((done / w.bytes) * 100);
      if (percent !== last) say(`Downloading ${w.file}: ${percent} %`);
      last = percent;
    },
  });
  return own;
}

async function program(say: Say): Promise<string> {
  const given = process.env["LIVE_LLAMA_SERVER"];
  if (given) return given;
  const path = join(LAB_DIR, release.dir, release.program);
  if (existsSync(path)) return path;
  const build = release.triples["aarch64-apple-darwin"];
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("set LIVE_LLAMA_SERVER: the pinned build is for Apple silicon");
  say("Downloading the model server");
  const res = await fetch(build.url);
  if (!res.ok) throw new Error(`the model server download answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== build.sha256) throw new Error("the model server archive has the wrong checksum");
  const tar = Bun.spawn(["tar", "-xzf", "-", "-C", LAB_DIR], { stdin: bytes });
  if ((await tar.exited) !== 0) throw new Error("the model server archive could not be unpacked");
  chmodSync(path, 0o755);
  return path;
}

export async function prepare(say: Say): Promise<{ program: string; model: string; ears: string }> {
  mkdirSync(LAB_DIR, { recursive: true });
  return { program: await program(say), model: await weight("model", say), ears: await weight("ears", say) };
}
