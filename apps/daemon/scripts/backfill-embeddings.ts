import { homedir } from "node:os";
import { join } from "node:path";
import { buildEmbeddingProvider, EmbeddingDrain, type EmbeddingProvider, MemoryStore } from "../domains/memory/index.js";

export interface BackfillReport {
  ftsInserted: number;
  factsEmbedded: number;
  messagesEmbedded: number;
  factsPendingAfter: number;
  messagesPendingAfter: number;
  providerAvailable: boolean;
}

const PENDING_REPORT_LIMIT = 1_000_000;

export async function runBackfill(
  store: MemoryStore,
  provider: EmbeddingProvider | null,
  opts: { quiet?: boolean } = {},
): Promise<BackfillReport> {
  const log = (m: string) => {
    if (!opts.quiet) console.log(`[backfill-embeddings] ${m}`);
  };

  const ftsInserted = store.backfillMessageFts();
  log(`message_fts: inserted ${ftsInserted} missing row(s)`);

  const providerAvailable = provider !== null;
  let factsEmbedded = 0;
  let messagesEmbedded = 0;

  if (provider) {
    await provider.warmup?.();
    const drain = new EmbeddingDrain(store, provider);
    const result = await drain.drain();
    factsEmbedded = result.factsEmbedded;
    messagesEmbedded = result.messagesEmbedded;
    log(`embedded ${factsEmbedded} fact(s), ${messagesEmbedded} message(s) (model=${provider.modelId})`);
  } else {
    log("no embedding provider available — lexical-only degrade (fts built above; 0 vectors embedded)");
  }

  const modelId = provider?.modelId ?? "";
  const factsPendingAfter = store.pendingFactEmbeddings(modelId, PENDING_REPORT_LIMIT).length;
  const messagesPendingAfter = store.pendingMessageEmbeddings(modelId, PENDING_REPORT_LIMIT).length;
  log(`pending after: ${factsPendingAfter} fact(s), ${messagesPendingAfter} message(s)`);

  return { ftsInserted, factsEmbedded, messagesEmbedded, factsPendingAfter, messagesPendingAfter, providerAvailable };
}

if (import.meta.main) {
  console.log("=== backfill-embeddings (ONE-TIME; hybrid-retrieval spec §3.3 D3c) ===");
  const argv = process.argv.slice(2);
  const dirIdx = argv.indexOf("--data-dir");
  const dataDir = dirIdx >= 0 ? argv[dirIdx + 1]! : join(homedir(), ".agentic-engine");
  console.log(`[backfill-embeddings] data dir: ${dataDir}`);
  const store = new MemoryStore({ dataDir });
  try {
    const provider = buildEmbeddingProvider({ dataDir });
    const report = await runBackfill(store, provider);
    console.log(`[backfill-embeddings] report: ${JSON.stringify(report)}`);
    if (report.providerAvailable) {
      const ok = report.factsPendingAfter === 0 && report.messagesPendingAfter === 0;
      console.log(ok ? "BACKFILL OK" : "BACKFILL INCOMPLETE — pending rows remain (see above)");
      store.close();
      process.exit(ok ? 0 : 1);
    } else {
      console.log("BACKFILL OK — lexical-only: fts built, embeddings skipped (no provider available)");
      store.close();
      process.exit(0);
    }
  } catch (err) {
    console.error(`[backfill-embeddings] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    store.close();
    process.exit(1);
  }
}
