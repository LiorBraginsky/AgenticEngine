import { join } from "node:path";
import { homeDir, hostEnv } from "@agentic/kernel";
import type { EmbeddingProvider } from "./embedding-provider.js";
import { FixtureEmbeddingProvider } from "./fixture-embedding-provider.js";
import { LocalWasmEmbeddingProvider } from "./local-wasm-embedding-provider.js";

export interface BuildEmbeddingProviderOpts {
  dataDir?: string;
}

export function buildEmbeddingProvider(opts?: BuildEmbeddingProviderOpts): EmbeddingProvider | null {
  const id = hostEnv()["EMBEDDING_PROVIDER"] ?? "local-wasm";
  const dataDir = opts?.dataDir ?? join(homeDir(), ".agentic-engine");

  switch (id) {
    case "local-wasm":
      return new LocalWasmEmbeddingProvider({ dataDir });
    case "fixture":
      return new FixtureEmbeddingProvider();
    case "none":
      return null;
    default:
      console.error(`[embedding] Unknown EMBEDDING_PROVIDER=${id} — embeddings disabled (lexical-only)`);
      return null;
  }
}
