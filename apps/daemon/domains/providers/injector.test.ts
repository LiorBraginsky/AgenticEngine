import { describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildInjector } from "./injector.js";
import { brainProvider } from "./brain-provider.js";
import { mockProvider } from "./mock-provider.js";
import { MemoryStore } from "../memory/index.js";
import { WriteGate } from "../memory/index.js";
import { RuleBasedScanner } from "../memory/index.js";
import { MemoryActionPort } from "../memory/index.js";

function freshMemoryActionPort(): MemoryActionPort {
  const dir = mkdtempSync(join(tmpdir(), "2c02-injector-"));
  const store = new MemoryStore({ dataDir: dir });
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(store, scanner);
  return new MemoryActionPort(store, gate, scanner);
}

describe("buildInjector", () => {
  it("(i) returns mock provider when env has no LLM_PROVIDER key", () => {
    const active = buildInjector({});
    expect(active.id).toBe("mock");
  });

  it("(ii) returns mock provider when LLM_PROVIDER='mock'", () => {
    const active = buildInjector({ LLM_PROVIDER: "mock" });
    expect(active.id).toBe("mock");
  });

  it("(iii) falls back to mock (no throw) when LLM_PROVIDER is unknown", () => {
    let thrown = false;
    let active: ReturnType<typeof buildInjector> | undefined;
    try {
      active = buildInjector({ LLM_PROVIDER: "does-not-exist" });
    } catch {
      thrown = true;
    }
    expect(thrown).toBe(false);
    expect(active?.id).toBe("mock");
  });

  it("(iv) exposes the AgentProvider port surface (.id string + .advance function)", () => {
    const active = buildInjector({});
    expect(typeof active.id).toBe("string");
    expect(typeof active.advance).toBe("function");
  });

  it("(v) LLM_PROVIDER='llm' with NO memoryActionPort dep returns the byte-identical singleton", () => {
    const active = buildInjector({ LLM_PROVIDER: "llm" });
    expect(active.id).toBe("llm");
    expect(active).toBe(brainProvider);
  });

  it("(v-b) the old LLM_PROVIDER='anthropic-api' is an alias for the same provider", () => {
    expect(buildInjector({ LLM_PROVIDER: "anthropic-api" })).toBe(brainProvider);
  });

  it("(vi) LLM_PROVIDER='anthropic-api' WITH a memoryActionPort dep returns a distinct llm instance (the port was threaded through construction)", () => {
    const memoryActionPort = freshMemoryActionPort();
    const active = buildInjector({ LLM_PROVIDER: "anthropic-api" }, { memoryActionPort });
    expect(active.id).toBe("llm");
    expect(active.supportsMemoryActions).toBe(true);
    expect(active).not.toBe(brainProvider);
  });

  it("(vii) LLM_PROVIDER='mock' WITH a memoryActionPort dep still returns the mock, unaffected", () => {
    const memoryActionPort = freshMemoryActionPort();
    const active = buildInjector({ LLM_PROVIDER: "mock" }, { memoryActionPort });
    expect(active.id).toBe("mock");
    expect(active).toBe(mockProvider);
  });

  it("(viii) a connectorToolPort alone also yields a distinct llm instance (Phase 3a D3)", async () => {
    let listed = 0;
    const connectorToolPort = {
      hasEnabledConnectors: () => true,
      listTools: async () => {
        listed += 1;
        return [];
      },
      callTool: async () => ({}),
      readResource: async () => ({}),
    };
    const active = buildInjector({ LLM_PROVIDER: "llm" }, { connectorToolPort });
    expect(active.id).toBe("llm");
    expect(active).not.toBe(brainProvider);
    const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in this test"));
    try {
      await active.advance(undefined, { type: "session_start", trigger: "user", text: "hi", client_session_id: "injector-test" });
    } finally {
      network.mockRestore();
    }
    expect(listed).toBe(1);
  });
});
