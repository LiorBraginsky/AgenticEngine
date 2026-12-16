/** The bridge domain's door re-exports, by name and unchanged, what code outside the domain uses. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as approvals from "./approvals.js";
import * as approveServer from "./approve-server.js";
import * as claudeCodeBridge from "./claude-code-bridge.js";
import * as claudeCodeTool from "./claude-code-tool.js";
import * as headless from "./headless.js";
import * as door from "./index.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("bridge door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "APPROVE_SERVER_FLAG",
      "ApprovalHost",
      "CLAUDE_CODE_STATUS_TOOL",
      "CLAUDE_CODE_TOOL",
      "ClaudeCodeBridge",
      "ClaudeCodeTool",
      "HeadlessClaudeCode",
      "VoiceApprovals",
      "findClaudeBinary",
      "quietWhileAsking",
      "runApproveServer",
      "tooBroad",
      "writeApproveMcpConfig",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      approvals,
      approveServer,
      claudeCodeBridge,
      claudeCodeTool,
      headless,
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
