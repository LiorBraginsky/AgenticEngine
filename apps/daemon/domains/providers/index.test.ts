import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as askedFor from "./asked-for.js";
import * as brainProvider from "./brain-provider.js";
import * as door from "./index.js";
import * as engineTools from "./engine-tools.js";
import * as injector from "./injector.js";
import * as llmAgentProvider from "./llm-agent-provider.js";
import * as memoryActionTools from "./memory-action-tools.js";
import * as memoryBlock from "./memory-block.js";
import * as memoryTurnSlice from "./memory-turn-slice.js";
import * as outsideText from "./outside-text.js";
import * as personWords from "./person-words.js";
import * as ruleTool from "./rule-tool.js";
import * as secondLook from "./second-look.js";
import * as systemPrompt from "./system-prompt.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("providers door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "EMPTY_REPLY_FALLBACK_TEXT",
      "MEMORY_ACTION_TOOLS_PARAM",
      "MEMORY_SECTION_HEADING",
      "OutsideText",
      "REMEMBERED_LABEL",
      "RuleTool",
      "SESSION_END_CLOSED_BY_REQUEST",
      "askedFor",
      "buildInjector",
      "buildOrdinalMap",
      "canBeTakenBack",
      "composeSystemPrompt",
      "createBrainProvider",
      "createLlmAgentProvider",
      "mayHoldPastedText",
      "personWords",
      "renderRules",
      "serializeToolResult",
      "takeMemoryMarks",
      "whatItDoes",
      "withRememberedIndex",
      "withoutMemoryMarks",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      askedFor,
      brainProvider,
      engineTools,
      injector,
      llmAgentProvider,
      memoryActionTools,
      memoryBlock,
      memoryTurnSlice,
      outsideText,
      personWords,
      ruleTool,
      secondLook,
      systemPrompt,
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
