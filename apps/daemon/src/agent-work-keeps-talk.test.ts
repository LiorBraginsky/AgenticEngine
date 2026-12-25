import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeBridge, ClaudeCodeTool } from "../domains/bridge/index.js";
import { VoiceHub } from "../domains/voice/index.js";
import { type EngineTools, wireExternalAgents } from "./features.js";

test("voice hears that an agent works also while its report is being written", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agent-work-"));
  const bridge = new ClaudeCodeBridge();
  const voiceHub = new VoiceHub({ enabled: false });
  const engineTools: EngineTools = {};
  const agents = wireExternalAgents({ bridge, voiceHub, dataDir, env: { HOME: dataDir, AGENTIC_CLAUDE_BIN: join(dataDir, "none") }, settingsFolder: () => null, engineTools });
  try {
    expect(engineTools.claudeCode).toBeInstanceOf(ClaudeCodeTool);
    expect(bridge.working()).toBe(false);
    let reporting = true;
    Object.defineProperty(engineTools.claudeCode, "reporting", { get: () => reporting });
    expect(bridge.working()).toBe(true);
    reporting = false;
    expect(bridge.working()).toBe(false);
  } finally {
    agents.stop();
    voiceHub.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
