import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as actionRecords from "./action-records.js";
import * as consolidationHook from "./consolidation-hook.js";
import * as conversationPage from "./conversation-page.js";
import * as currentConversation from "./current-conversation.js";
import * as dayRecords from "./day-records.js";
import * as debugLog from "./debug-log.js";
import * as distillerRegistration from "./distiller-registration.js";
import * as embeddingDrain from "./embedding/embedding-drain.js";
import * as embeddingProviderSelector from "./embedding/embedding-provider-selector.js";
import * as factDates from "./fact-dates.js";
import * as factsBlock from "./facts-block.js";
import * as engineSays from "./engine-says.js";
import * as spokenReplies from "./spoken-replies.js";
import * as fixtureEmbeddingProvider from "./embedding/fixture-embedding-provider.js";
import * as hybridRanker from "./embedding/hybrid-ranker.js";
import * as localWasmEmbeddingProvider from "./embedding/local-wasm-embedding-provider.js";
import * as hatch from "./hatch.js";
import * as httpRoutes from "./http-routes.js";
import * as idleConsolidation from "./idle-consolidation.js";
import * as door from "./index.js";
import * as memoryActionPort from "./memory-action-port.js";
import * as memoryProvider from "./memory-provider.js";
import * as memoryProviderSelector from "./memory-provider-selector.js";
import * as normalizeFactText from "./normalize-fact-text.js";
import * as dumbTailProvider from "./providers/dumb-tail-provider.js";
import * as smartDistillerProvider from "./providers/smart-distiller-provider.js";
import * as memoryScanner from "./scanner/memory-scanner.js";
import * as pageForgetter from "./page-forgetter.js";
import * as pageKeeper from "./page-keeper.js";
import * as recordsForTurn from "./records-for-turn.js";
import * as store from "./store.js";
import * as swappableMemoryProvider from "./swappable-memory-provider.js";
import * as threadLifecycle from "./thread-lifecycle.js";
import * as writeGate from "./write-gate.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("memory door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "BLOCK_CHARS_MAX",
      "CHANGED_SUMMARY",
      "ConsolidationHook",
      "ConversationPages",
      "DayRecords",
      "DumbTailProvider",
      "ENGINE_PLACE",
      "EmbeddingDrain",
      "EngineSays",
      "FactsBlocks",
      "FixtureEmbeddingProvider",
      "Hatch",
      "HybridRanker",
      "IdleConsolidator",
      "LOCAL_BLOCK_CHARS_MAX",
      "LocalWasmEmbeddingProvider",
      "MEMORY_ACTIONS_MAX_PER_TURN",
      "MEMORY_PLACE",
      "MEMORY_SEARCH_MAX_PER_TURN",
      "MemoryActionPort",
      "MemoryStore",
      "PageForgetter",
      "PageKeeper",
      "REMEMBERED_LABEL",
      "RuleBasedScanner",
      "SEARCH_FAILED",
      "SmartDistillerProvider",
      "SwappableMemoryProvider",
      "ThreadLifecycle",
      "WriteGate",
      "buildEmbeddingProvider",
      "buildMemoryProvider",
      "createSummaryModel",
      "currentConversationId",
      "lastRepliesToSpeech",
      "memDebug",
      "memoryIdleMsFromEnv",
      "memoryRoutes",
      "normalizeFactText",
      "recordSearch",
      "registerDistiller",
      "savedMark",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      actionRecords,
      consolidationHook,
      conversationPage,
      currentConversation,
      dayRecords,
      debugLog,
      distillerRegistration,
      embeddingDrain,
      embeddingProviderSelector,
      factDates,
      factsBlock,
      engineSays,
      spokenReplies,
      fixtureEmbeddingProvider,
      hybridRanker,
      localWasmEmbeddingProvider,
      hatch,
      httpRoutes,
      idleConsolidation,
      memoryActionPort,
      memoryProvider,
      memoryProviderSelector,
      normalizeFactText,
      dumbTailProvider,
      smartDistillerProvider,
      memoryScanner,
      pageForgetter,
      pageKeeper,
      recordsForTurn,
      store,
      swappableMemoryProvider,
      threadLifecycle,
      writeGate,
    ];
    expect(doorMismatches(door, sources)).toEqual([]);
  });

  test("no file inside the domain imports the door", () => {
    const files = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(ts|tsx)$/.test(name))
      .map((name) => {
        const path = join(import.meta.dir, name);
        return { path: relative(ROOT, path).split("\\").join("/"), text: readFileSync(path, "utf8") };
      });
    expect(files.map((f) => f.path)).toContain(DOOR);
    expect(doorSelfImports(files, DOOR)).toEqual([]);
  });
});
