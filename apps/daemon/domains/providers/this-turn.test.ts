import { expect, test } from "bun:test";
import type { ModelClient, ModelRequest } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import type { EngineToolPort } from "./engine-tools.js";
import type { AdvanceHooks } from "./provider.js";

async function systemFor(model: string, hooks: AdvanceHooks, trigger: "user" | "cron" | "external" = "user", engineToolPort?: EngineToolPort, local = false): Promise<string> {
  const requests: ModelRequest[] = [];
  const client: ModelClient = {
    ref: { provider: "any-vendor", model, ...(local ? { local } : {}) },
    capabilities: { tools: engineToolPort !== undefined, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(req);
      yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: "end", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
  };
  const state = { phase: "done" as const, session_id: "", messages: [{ role: "user" as const, content: "[remembered] likes tea" }], rememberedCount: 1 };
  await createLlmAgentProvider({ id: "llm", model: client, ...(engineToolPort ? { engineToolPort } : {}) }).advance(state, { type: "session_start", trigger, text: "hi", client_session_id: "c" }, hooks);
  return requests[0]!.system;
}

test("any model, with tools or without, is told its own name as the connection knows it", async () => {
  expect(await systemFor("family/some-model-2", {})).toContain('the model "family/some-model-2"');
  expect(await systemFor("local:4b", {})).toContain('the model "local:4b"');
});

test("the model is told that the user spoke or typed, and the facts still come last", async () => {
  const spoken = await systemFor("m", { input: async () => "voice" });
  expect(spoken).toContain("The user SPOKE their latest message");
  expect(spoken).toEndWith("1. likes tea");
  const typed = await systemFor("m", { input: async () => "text" });
  expect(typed).toContain("The user TYPED their latest message");
  expect(typed).not.toContain("SPOKE");
});

test("nothing is claimed about the user's input when it is unknown or the user did not start the turn", async () => {
  for (const system of [await systemFor("m", {}), await systemFor("m", { input: async () => "text" }, "cron")]) {
    expect(system).not.toContain("SPOKE");
    expect(system).not.toContain("TYPED");
  }
});

test("a question asked by a button is not the user's own words, and the model knows whether the answer is spoken", async () => {
  const spoken = await systemFor("m", { input: async () => "voice" }, "external");
  expect(spoken).toContain("The user PRESSED a button");
  expect(spoken).toContain("the language they use in this conversation");
  expect(spoken).toContain("Your reply is spoken to them.");
  expect(spoken).not.toContain("SPOKE");
  expect(await systemFor("m", { input: async () => "text" }, "external")).not.toContain("is spoken to them");
});

test("only a remote model that can use tools and is spoken to is asked for a few words before it starts to work", async () => {
  const port: EngineToolPort = {
    tools: () => [{ name: "look", description: "d", inputSchema: { type: "object" } }],
    handles: (n) => n === "look",
    call: async () => ({ content: "{}", summary: "Did it" }),
  };
  const asked = "one spoken sentence of two to five words";
  expect(await systemFor("m", { input: async () => "voice" }, "user", port)).toContain(asked);
  expect(await systemFor("m", { input: async () => "text" }, "user", port)).not.toContain(asked);
  expect(await systemFor("m", { input: async () => "voice" })).not.toContain(asked);
  expect(await systemFor("m", { input: async () => "voice" }, "user", port, true)).not.toContain(asked);
});

test("the model is told which models listen and speak, on every turn, also a typed one", async () => {
  const speechModels = () => ({
    hears: { name: "Ears" },
    hearsAgain: [{ lang: "uk", model: { name: "Ukrainian ears" } }],
    speaks: [
      { langs: ["en", "pl"], model: { name: "tts-9", via: "Some service" } },
      { langs: ["uk"], model: { name: "System voice" }, insteadOf: { name: "Nice voice" } },
      { langs: ["de"], model: undefined, insteadOf: { name: "German voice" } },
    ],
  });
  for (const input of ["voice", "text"] as const) {
    const system = await systemFor("brain-1", { input: async () => input, speechModels });
    expect(system).toContain('the model "brain-1"');
    expect(system).toContain('- Listening: "Ears" (on this computer). Phrases in Ukrainian are heard a second time by "Ukrainian ears" (on this computer).');
    expect(system).toContain('English, Polish: "tts-9" (through "Some service")');
    expect(system).toContain('Ukrainian: "System voice" (on this computer), because "Nice voice" (on this computer) does not work now');
    expect(system).toContain("German: no voice, silent, because");
  }
});

test("with voice off or no listening model on disk the model is told so, and with nothing known nothing is claimed", async () => {
  expect(await systemFor("m", { speechModels: () => "off" })).toContain("Voice is off in the app");
  expect(await systemFor("m", { speechModels: () => "failed" })).toContain("Voice could not start in the app");
  expect(await systemFor("m", { speechModels: () => ({ hears: undefined, hearsAgain: [], speaks: [] }) })).toContain("- Listening: no model, it is not downloaded yet.");
  expect(await systemFor("m", {})).not.toMatch(/Listening:|Voice is off|could not start/);
});

test("adding a language is one of the calls made with no words before", async () => {
  const port: EngineToolPort = { tools: () => [{ name: "look", description: "d", inputSchema: { type: "object" } }], handles: () => true, call: async () => ({ content: "{}", summary: "Did it" }) };
  expect(await systemFor("m", { input: async () => "voice" }, "user", port)).toMatch(/adding a language[^.]*are the exception: call those with no words before/);
});
