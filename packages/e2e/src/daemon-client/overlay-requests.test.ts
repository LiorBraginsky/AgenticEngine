import { describe, expect, test } from "bun:test";
import { createDaemonClient, type DaemonClient } from "@agentic/daemon-client";
import * as connectors from "../../../../apps/overlay/src/connectors/connectors-api.js";
import { fetchConversationPage, fetchFacts } from "../../../../apps/overlay/src/memory/memory-api.js";
import { editFact, forgetFact } from "../../../../apps/overlay/src/memory/memory-write.js";
import { runMemoryCheck } from "../../../../apps/overlay/src/memory-liveness.js";
import { fetchOutbox, fetchProactiveStatus, postCardEvent, restoreTrigger, unmuteToday } from "../../../../apps/overlay/src/proactive/api.js";
import { createRitualsApi } from "../../../../apps/overlay/src/rituals/api.js";
import { answerRule, editRules, loadRules } from "../../../../apps/overlay/src/rules/api.js";
import * as settings from "../../../../apps/overlay/src/settings/api.js";
import { loadServiceVoices, loadVoiceSample, loadVoiceServices } from "../../../../apps/overlay/src/settings/voice/api.js";

const BASE = "http://127.0.0.1:4321";
const TOKEN = ["tok", "test", "abcdef"].join("-");
const UUID = "0b7e6f2a-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

interface Seen {
  url: string;
  method: string;
  methodGiven: boolean;
  headers: unknown;
  body: unknown;
  signal: boolean;
}

function recorder(): { seen: Seen[]; fetchFn: (url: string, init?: RequestInit) => Promise<Response> } {
  const seen: Seen[] = [];
  return {
    seen,
    fetchFn: (url, init = {}) => {
      seen.push({ url, method: init.method ?? "GET", methodGiven: "method" in init, headers: init.headers, body: init.body, signal: init.signal !== undefined });
      return Promise.resolve(new Response("{}", { status: 200 }));
    },
  };
}

type Kind = "settings" | "rituals" | "connectors" | "memory";
interface Case {
  name: string;
  kind: Kind;
  today: (fetchFn: (url: string, init?: RequestInit) => Promise<Response>) => Promise<unknown>;
  viaClient: (c: DaemonClient) => Promise<unknown>;
}

const sdeps = (fetchFn: (url: string, init?: RequestInit) => Promise<Response>) => ({ fetchFn, baseUrl: BASE, token: TOKEN });
const rituals = (fetchFn: (url: string, init?: RequestInit) => Promise<Response>) => createRitualsApi({ fetchFn, baseUrl: BASE, token: () => TOKEN });
const engine = { version: 1 } as unknown as Parameters<typeof settings.saveSettings>[1];
const JSON_CT = { "content-type": "application/json" } as const;
const JSON_CT_CAPS = { "Content-Type": "application/json" } as const;

const CASES: Case[] = [
  { name: "settings load", kind: "settings", today: (f) => settings.loadSettings(sdeps(f)), viaClient: (c) => c.send("settings.view") },
  {
    name: "settings save with if-match",
    kind: "settings",
    today: (f) => settings.saveSettings(sdeps(f), engine, "rev-1"),
    viaClient: (c) => c.send("settings.save", { body: engine }, { headers: { "if-match": '"rev-1"' } }),
  },
  { name: "settings save without if-match", kind: "settings", today: (f) => settings.saveSettings(sdeps(f), engine), viaClient: (c) => c.send("settings.save", { body: engine }) },
  {
    name: "settings key",
    kind: "settings",
    today: (f) => settings.storeKey(sdeps(f), "openai", "fake-value"),
    viaClient: (c) => c.send("settings.key", { body: { provider: "openai", value: "fake-value" } }),
  },
  { name: "voice models", kind: "settings", today: (f) => settings.loadVoiceModels(sdeps(f)), viaClient: (c) => c.send("settings.voice-models") },
  {
    name: "voice model download",
    kind: "settings",
    today: (f) => settings.requestVoiceDownload(sdeps(f), "kokoro-en"),
    viaClient: (c) => c.send("settings.voice-models-download", { body: { model: "kokoro-en" } }),
  },
  {
    name: "voice model remove",
    kind: "settings",
    today: (f) => settings.removeVoiceModel(sdeps(f), "kokoro-en"),
    viaClient: (c) => c.send("settings.voice-models-remove", { body: { model: "kokoro-en" } }),
  },
  {
    name: "voice model stop",
    kind: "settings",
    today: (f) => settings.stopVoiceModel(sdeps(f), "kokoro-en"),
    viaClient: (c) => c.send("settings.voice-models-stop", { body: { model: "kokoro-en" } }),
  },
  { name: "voice services", kind: "settings", today: (f) => loadVoiceServices(sdeps(f)), viaClient: (c) => c.send("settings.voice-services") },
  {
    name: "voices of a service",
    kind: "settings",
    today: (f) => loadServiceVoices(sdeps(f), "north", "ada"),
    viaClient: (c) => c.send("settings.voice-services-voices", { query: { service: "north", q: "ada" } }),
  },
  {
    name: "voice sample",
    kind: "settings",
    today: (f) => loadVoiceSample(sdeps(f), { model: "kokoro-en", voice: "one" }),
    viaClient: (c) => c.send("settings.voice-sample", { query: { model: "kokoro-en", voice: "one" } }),
  },
  { name: "rules", kind: "settings", today: (f) => loadRules(sdeps(f)), viaClient: (c) => c.send("settings.rules") },
  { name: "rule card answer", kind: "settings", today: (f) => answerRule(sdeps(f), { id: UUID, answer: "remove" }), viaClient: (c) => c.send("settings.rules-answer", { body: { id: UUID, answer: "remove" } }) },
  { name: "rule edit", kind: "settings", today: (f) => editRules(sdeps(f), { before: "a", text: "b" }), viaClient: (c) => c.send("settings.rules-edit", { body: { before: "a", text: "b" } }) },
  { name: "turns", kind: "settings", today: (f) => settings.loadTurns(sdeps(f)), viaClient: (c) => c.send("settings.turns") },
  {
    name: "outbox with epoch",
    kind: "settings",
    today: (f) => fetchOutbox(sdeps(f), { epoch: "ep-1", after: 3 }),
    viaClient: (c) => c.send("proactive.list", { query: { after: "3", epoch: "ep-1" } }),
  },
  { name: "outbox first poll", kind: "settings", today: (f) => fetchOutbox(sdeps(f), { epoch: null, after: 0 }), viaClient: (c) => c.send("proactive.list", { query: { after: "0" } }) },
  {
    name: "card event",
    kind: "settings",
    today: (f) => postCardEvent(sdeps(f), UUID, "opened"),
    viaClient: (c) => c.send("proactive.item", { params: { id: UUID }, body: { event: "opened" } }),
  },
  { name: "proactive status", kind: "settings", today: (f) => fetchProactiveStatus(sdeps(f)), viaClient: (c) => c.send("proactive.status") },
  { name: "unmute (body {})", kind: "settings", today: (f) => unmuteToday(sdeps(f)), viaClient: (c) => c.send("proactive.unmute", { body: {} }) },
  { name: "restore", kind: "settings", today: (f) => restoreTrigger(sdeps(f), "k"), viaClient: (c) => c.send("proactive.restore", { body: { key: "k" } }) },
  {
    name: "rituals view",
    kind: "rituals",
    today: (f) => rituals(f).view().catch(() => undefined),
    viaClient: (c) => c.send("rituals.view", undefined, { headers: JSON_CT }),
  },
  {
    name: "run start (body {}: the daemon binds the one conversation)",
    kind: "rituals",
    today: (f) => rituals(f).start("run-1"),
    viaClient: (c) => c.send("rituals.run-start", { params: { id: "run-1" }, body: {} }),
  },
  { name: "run skip (body {})", kind: "rituals", today: (f) => rituals(f).skip("run-1"), viaClient: (c) => c.send("rituals.run-skip", { params: { id: "run-1" }, body: {} }) },
  {
    name: "ritual enable",
    kind: "rituals",
    today: (f) => rituals(f).setRitualEnabled("r 1", false),
    viaClient: (c) => c.send("rituals.update", { params: { id: "r 1" }, body: { enabled: false } }),
  },
  { name: "ritual delete", kind: "rituals", today: (f) => rituals(f).deleteRitual("r1"), viaClient: (c) => c.send("rituals.delete", { params: { id: "r1" }, body: {} }) },
  {
    name: "commitment update",
    kind: "rituals",
    today: (f) => rituals(f).setCommitment("c1", { status: "done" }),
    viaClient: (c) => c.send("commitments.update", { params: { id: "c1" }, body: { status: "done" } }),
  },
  { name: "commitment delete", kind: "rituals", today: (f) => rituals(f).deleteCommitment("c1"), viaClient: (c) => c.send("commitments.delete", { params: { id: "c1" }, body: {} }) },
  { name: "connectors list", kind: "connectors", today: (f) => connectors.listConnectors(sdeps(f)), viaClient: (c) => c.send("connectors.list") },
  {
    name: "connector add",
    kind: "connectors",
    today: (f) => connectors.addConnector(sdeps(f), { name: "X", transport: { type: "http", url: "https://example.com/mcp" } } as never),
    viaClient: (c) => c.send("connectors.add", { body: { name: "X", transport: { type: "http", url: "https://example.com/mcp" } } as never }, { headers: JSON_CT_CAPS }),
  },
  {
    name: "connector update",
    kind: "connectors",
    today: (f) => connectors.updateConnector(sdeps(f), "a/b", { enabled: false }),
    viaClient: (c) => c.send("connectors.update", { params: { id: "a/b" }, body: { enabled: false } }, { headers: JSON_CT_CAPS }),
  },
  { name: "connector check (no body)", kind: "connectors", today: (f) => connectors.checkConnector(sdeps(f), "c1"), viaClient: (c) => c.send("connectors.check", { params: { id: "c1" } }) },
  { name: "connector delete", kind: "connectors", today: (f) => connectors.deleteConnector(sdeps(f), "c1"), viaClient: (c) => c.send("connectors.remove", { params: { id: "c1" } }) },
  {
    name: "import preview",
    kind: "connectors",
    today: (f) => connectors.previewClaudeDesktopImport(sdeps(f)),
    viaClient: (c) => c.send("connectors.import", { body: { confirm: false } }, { headers: JSON_CT_CAPS }),
  },
  {
    name: "import confirm",
    kind: "connectors",
    today: (f) => connectors.confirmClaudeDesktopImport(sdeps(f), ["a"]),
    viaClient: (c) => c.send("connectors.import", { body: { confirm: true, names: ["a"] } }, { headers: JSON_CT_CAPS }),
  },
  { name: "catalog", kind: "connectors", today: (f) => connectors.listCatalog(sdeps(f)), viaClient: (c) => c.send("connectors.catalog") },
  {
    name: "catalog add",
    kind: "connectors",
    today: (f) => connectors.addFromCatalog(sdeps(f), "notion"),
    viaClient: (c) => c.send("connectors.catalog-add", { params: { entry: "notion" }, body: {} }, { headers: JSON_CT_CAPS }),
  },
  { name: "oauth start (no body)", kind: "connectors", today: (f) => connectors.startOAuth(sdeps(f), "c1"), viaClient: (c) => c.send("connectors.oauth-start", { params: { id: "c1" } }) },
  {
    name: "app call",
    kind: "connectors",
    today: (f) => connectors.callAppTool(sdeps(f), { connector_id: "c1", tool_name: "t", arguments: {} }),
    viaClient: (c) => c.send("connectors.apps-call", { body: { connector_id: "c1", tool_name: "t", arguments: {} } }, { headers: JSON_CT_CAPS }),
  },
  {
    name: "open link",
    kind: "connectors",
    today: (f) => connectors.openLink(sdeps(f), "https://example.com/a"),
    viaClient: (c) => c.send("connectors.open-link", { body: { url: "https://example.com/a" } }, { headers: JSON_CT_CAPS }),
  },
  { name: "conversation", kind: "memory", today: (f) => fetchConversationPage(sdeps(f), "abc_-1", 30), viaClient: (c) => c.send("memory.conversation", { query: { limit: "30", before: "abc_-1" } }) },
  { name: "facts", kind: "memory", today: (f) => fetchFacts(sdeps(f)), viaClient: (c) => c.send("memory.facts") },
  {
    name: "liveness",
    kind: "memory",
    today: (f) => runMemoryCheck(f, `${BASE}/memory/threads`, TOKEN),
    viaClient: (c) => c.send("memory.threads", undefined, { timeoutMs: 2500, read: (r) => r.json() }),
  },
  {
    name: "forget fact",
    kind: "memory",
    today: (f) => forgetFact(sdeps(f), "f1"),
    viaClient: (c) => c.send("memory.forget", { body: { target_type: "fact", fact_id: "f1", reason: "hatch-forget" } }, { headers: JSON_CT_CAPS }),
  },
  {
    name: "edit fact",
    kind: "memory",
    today: (f) => editFact(sdeps(f), "f1", "new"),
    viaClient: (c) => c.send("memory.edit", { body: { target_type: "fact", fact_id: "f1", replacement: "new", reason: "hatch-fact-edit" } }, { headers: JSON_CT_CAPS }),
  },
];

const strip = (s: Seen): Omit<Seen, "methodGiven"> => ({ url: s.url, method: s.method, headers: s.headers, body: s.body, signal: s.signal });

describe("the overlay's requests, through send", () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const today = recorder();
      await c.today(today.fetchFn);
      const via = recorder();
      const client = createDaemonClient({ fetchFn: via.fetchFn, token: () => TOKEN, baseUrl: BASE, ...(c.kind === "rituals" ? { authHeader: "authorization" as const } : {}) });
      await c.viaClient(client);
      expect(today.seen).toHaveLength(1);
      expect(via.seen).toHaveLength(1);
      expect(strip(via.seen[0]!)).toEqual(strip(today.seen[0]!));
      expect(today.seen[0]!.methodGiven).toBe(true);
      expect(via.seen[0]!.methodGiven).toBe(true);
    });
  }

  test("the settings provider-setup GET (fetchLocalModels, module-private) has the same request", async () => {
    const today: Seen = { url: `${BASE}/settings/local-models?endpoint=${encodeURIComponent("ollama")}`, method: "GET", methodGiven: true, headers: { Authorization: `Bearer ${TOKEN}` }, body: undefined, signal: true };
    const via = recorder();
    await createDaemonClient({ fetchFn: via.fetchFn, token: TOKEN, baseUrl: BASE }).send("settings.local-models", { query: { endpoint: "ollama" } }, { read: (r) => r.json() });
    expect(via.seen).toEqual([today]);
  });
});
