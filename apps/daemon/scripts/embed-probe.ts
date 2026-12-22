import { homedir } from "node:os";
import { join } from "node:path";
import { LocalWasmEmbeddingProvider } from "../domains/memory/index.js";

function l2norm(v: Float32Array): number {
  let s = 0;
  for (const x of v) s += x * x;
  return Math.sqrt(s);
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}

if (import.meta.main) {
  console.log("=== embed-probe (LocalWasmEmbeddingProvider dogfood smoke) ===");
  const argv = process.argv.slice(2);
  const dirIdx = argv.indexOf("--data-dir");
  const dataDir = dirIdx >= 0 ? argv[dirIdx + 1]! : join(homedir(), ".agentic-engine");
  console.log(`[embed-probe] data dir: ${dataDir}`);

  const provider = new LocalWasmEmbeddingProvider({ dataDir });
  console.log(`[embed-probe] warming up (AGENTIC_EMBED_AUTODOWNLOAD=${process.env["AGENTIC_EMBED_AUTODOWNLOAD"] ?? "0"})...`);
  await provider.warmup();

  const ua = "мій улюблений колір синій";
  const en = "my favorite color is blue";
  const result = await provider.embed([ua, en]);

  if (result === null) {
    console.error("[embed-probe] FAIL: embed() returned null — model not available");
    process.exit(1);
  }

  const [uaVec, enVec] = result;
  console.log(`[embed-probe] modelId=${provider.modelId} dims=${provider.dims}`);
  console.log(`[embed-probe] UA_NORM=${l2norm(uaVec!)}`);
  console.log(`[embed-probe] EN_NORM=${l2norm(enVec!)}`);
  console.log(`[embed-probe] UA_EN_COSINE=${cosine(uaVec!, enVec!)}`);
  console.log("[embed-probe] PROBE OK");
  process.exit(0);
}
