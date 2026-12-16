import { Proactivity } from "../domains/proactivity/service.js";
import { defaultSignalSource, type SignalSource } from "../domains/proactivity/signals.js";
import { handleProactiveHttp, isProactivePath } from "../domains/proactivity/http.js";
import { speakFirstVoice } from "../domains/proactivity/voice-port.js";
import { parseEnvelope, type Envelope } from "@agentic/protocol";
import { resolveTts } from "../domains/settings/catalog.js";
import { isOriginAllowed } from "./origin.js";
import { buildInjector } from "../domains/providers/injector.js";
import type { AgentProvider, ProviderSessionState, ProviderInput, MemoryTurnSlice } from "../domains/providers/provider.js";
import { withRememberedIndex, buildOrdinalMap } from "../domains/providers/memory-turn-slice.js";
import { MemoryStore } from "../domains/memory/store.js";
import { WriteGate } from "../domains/memory/write-gate.js";
import type { EmbeddingProvider } from "../domains/memory/embedding/embedding-provider.js";
import { buildEmbeddingProvider } from "../domains/memory/embedding/embedding-provider-selector.js";
import { EmbeddingDrain } from "../domains/memory/embedding/embedding-drain.js";
import { HybridRanker } from "../domains/memory/embedding/hybrid-ranker.js";
import { RuleBasedScanner } from "../domains/memory/scanner/memory-scanner.js";
import { ThreadLifecycle } from "../domains/memory/thread-lifecycle.js";
import { ConsolidationHook } from "../domains/memory/consolidation-hook.js";
import { IdleConsolidator, memoryIdleMsFromEnv } from "../domains/memory/idle-consolidation.js";
import { SqliteRitualStore } from "../domains/rituals/store.js";
import { RitualScheduler } from "../domains/rituals/scheduler.js";
import { PrepWorker } from "../domains/rituals/prep.js";
import { RitualTools } from "../domains/rituals/tools.js";
import { handleRitualsHttp, isRitualsPath } from "../domains/rituals/http-routes.js";
import { NO_PROACTIVITY } from "../domains/rituals/no-proactivity.js";
import type { ProactivityPort } from "../domains/proactivity/types.js";
import { createRoleModelClient } from "../domains/models/role-client.js";
import { BrainToolDetector } from "../domains/models/tool-support.js";
import { buildMemoryProvider } from "../domains/memory/memory-provider-selector.js";
import type { MemoryProvider } from "../domains/memory/memory-provider.js";
import { registerDistiller } from "../domains/memory/distiller-registration.js";
import { Hatch } from "../domains/memory/hatch.js";
import { MemoryActionPort } from "../domains/memory/memory-action-port.js";
import { handleMemoryHttp } from "../domains/memory/http-routes.js";
import { TokenStore } from "../domains/memory/token-store.js";
import { memDebug, previewStr } from "../domains/memory/debug-log.js";
import { ConnectorStore } from "../domains/connectors/store.js";
import { ConnectorManager } from "../domains/connectors/manager.js";
import { createKeychainConnectorSecrets } from "../domains/connectors/secrets.js";
import { handleConnectorsHttp, openLinkMacOS, type OpenLinkFn } from "../domains/connectors/http-routes.js";
import { SettingsStore } from "../domains/settings/store.js";
import { applySettingsUnderEnv, envBeforeSettings, relayerSettings, type LayerResult } from "../domains/settings/env-layer.js";
import { SwappableMemoryProvider } from "../domains/memory/swappable-memory-provider.js";
import { handleSettingsHttp, isSettingsPath, type KeyState } from "../domains/settings/http-routes.js";
import { newlyChosenModels, uvDownloader, VoiceModelLibrary } from "../domains/settings/voice-models.js";
import { resolveSecret, type ApiKeyName } from "../domains/secrets/cloud-secrets.js";
import { createSecretStore, type SetResult } from "../domains/secrets/secret-store.js";
import { ENGINE_EXAMPLES_FLAG, runEngineExamplesServer } from "../domains/connectors/examples/engine-examples-server.js";
import { VOICE_WS_PATH } from "@agentic/voice-wire";
import { VoiceHub, voiceHubOptionsFromEnv } from "../domains/voice/hub.js";
import { ClaudeCodeBridge, type AnnounceResult } from "../domains/bridge/claude-code-bridge.js";
import { BRIDGE_WS_PATH } from "../domains/bridge/wire.js";
import { createProjectWorkers } from "../domains/projects/setup.js";
import { ClaudeCodeTool } from "../domains/bridge/claude-code-tool.js";
import type { EngineToolPort } from "../domains/providers/engine-tools.js";
import type { ProjectsTool } from "../domains/projects/projects-tool.js";
import { EndConversationTool } from "../domains/voice/end-conversation-tool.js";
import { createBrainProvider } from "../domains/providers/brain-provider.js";
import { TurnTrace } from "./turn-trace.js";
import { installCrashHandlers, installLogGuard, maxLogBytesFromEnv } from "./log-guard.js";
import { roleTarget } from "../domains/models/config.js";
import type { ModelClient } from "../domains/models/types.js";
import { ApprovalHost, quietWhileAsking, VoiceApprovals, writeApproveMcpConfig, type Decision } from "../domains/bridge/approvals.js";
import { APPROVE_SERVER_FLAG, runApproveServer } from "../domains/bridge/approve-server.js";
import { ReplyTap, type ReplyTextEvent } from "../domains/voice/reply-tap.js";
import { makeShutdown, parseDaemonPort, parseParentPid, settlePending, trackPending, watchParent } from "./lifecycle.js";

/**
 * Bun.serve idleTimeout (seconds). Must exceed every HTTP route's own worst case, the longest
 * being POST /connectors/apps/call (APP_CALL_DEADLINE_MS = 45 s). Bun caps it at 255.
 */
export const DAEMON_HTTP_IDLE_TIMEOUT_S = 60;

/** Bun.serve `error`: the error goes to the log through console (redacted), the caller gets no detail. */
export function requestFailed(err: unknown): Response {
  console.error("[daemon] request failed:", err);
  return new Response("internal error", { status: 500 });
}

export const DAEMON_HOST = "127.0.0.1"; // loopback only (ADR-0003 p.3)
export const DAEMON_PORT = 7777;

export { resolveDataDir } from "./data-dir.js";
import { resolveDataDir } from "./data-dir.js";

/** Keychain status for the settings screen; the value itself never leaves resolveSecret. */
function keychainStatus(name: ApiKeyName): KeyState {
  const r = resolveSecret(name);
  if (r.ok) return "present";
  return r.reason === "missing" ? "missing" : r.reason === "acl_denied" ? "denied" : "unavailable";
}

export interface DaemonOptions {
  /** The settings store; built from the data dir when omitted (tests). */
  settings?: SettingsStore;
  /** Who-handled-each-turn trace; built over <dataDir>/logs when omitted. */
  trace?: TurnTrace;
  /** What applySettingsUnderEnv did at boot. */
  bootLayer?: LayerResult;
  /** The env the model layer reads and saved settings update live. Default Bun.env. */
  env?: Record<string, string | undefined>;
  /** Keychain status seam for tests. */
  keyStatus?: (name: ApiKeyName) => KeyState;
  /** Keychain writer seam for tests; production uses SecretStore.set (macOS only). */
  setKey?: (name: ApiKeyName, value: string) => Promise<SetResult>;
  /** Phase 3a connector store + manager; production builds them over <dataDir> and the Keychain.
   *  The manager doubles as the brain's ConnectorToolPort, so an injected provider should be
   *  built with the same manager. */
  connectors?: { store: ConnectorStore; manager: ConnectorManager };
  /** Opens http(s) links for POST /connectors/open-link; default `/usr/bin/open <url>`. */
  openLink?: OpenLinkFn;
  /** Voice model library seam for tests; production reads the HF cache and downloads with uv on macOS. */
  voiceModels?: VoiceModelLibrary;
  /** Test seam: the brain's model. The daemon builds the brain over it with all its tool planes
   *  (memory, connectors, engine tools), unlike an injected `provider`. */
  brainModel?: ModelClient;
  /** Speak first (spec proactivity-speak-first): host signals for the hard blocks. Default: ioreg on macOS, all unknown elsewhere. */
  signals?: SignalSource;
  /** Test seam: receives the daemon's ProactivityPort (in-process trigger sources use the local instance). */
  onProactivity?: (port: ProactivityPort) => void;
  /** Test seam: where ritual and reminder offers go. Default: the daemon's own speak-first service. */
  proactivity?: ProactivityPort;
  /** Test seam: the clock of the rituals scheduler, tools and routes. */
  ritualsNow?: () => number;
  /** Test seam: the rituals scheduler's tick interval (default 30 s). */
  ritualsTickMs?: number;
  /**
   * The external-agent feature (Claude Code bridge, headless workers, project discovery). OFF
   * until it has protection: when off it registers nothing. Default `AGENTIC_EXTERNAL_AGENTS=1`.
   */
  externalAgents?: boolean;
}

const sessions = new Map<string, ProviderSessionState>();
/** The provider each multi-step session started on, so a Settings switch mid-session (e.g. a
 *  pending picker) still finishes on it. Same lifetime as `sessions`. */
const sessionProviders = new Map<string, AgentProvider>();
/** thread-forget 2e §0.5 [critic MAJOR-1]: module-level refcount registry (matches `sessions`).
 * refcount because two sockets can adopt one thread. inc on first session_start-bind, dec per
 * touched id on close. isThreadLive rides MemoryHttpDeps (daemon-internal — NOT the wire). */
const liveThreads = new Map<string, number>();
type SocketData = {
  sessionIds: Set<string>;
  activeThreadId?: string;
  dismissedThreadIds?: Set<string>;
  // CM-03: every durable thread this connection touched (one per session_start).
  // close(ws) dismisses each not-yet-dismissed one. A single value (activeThreadId)
  // is insufficient — a same-socket thread switch must dismiss BOTH on close (spec §3.2).
  touchedThreadIds?: Set<string>;
  /** thread-forget 2e (chunk-02 review MAJOR-1): set as the FIRST statement in close(ws).
   * The message handler is async and can still be suspended inside `await lifecycle.beginTurn`
   * (parked on memoryProvider.retrieve()/whenIdle) when close() fires and runs its decrement
   * loop to completion — landing an increment AFTER the decrement would strand liveThreads at
   * a permanently-nonzero refcount (thread stuck 409 until daemon restart). The increment site
   * checks this flag and skips (both the increment AND the touched.add) once the socket is closed. */
  closed?: boolean;
  /** voice-in-app-v1: set at upgrade for `/voice` sockets; their frames go to the VoiceHub only. */
  voice?: true;
  /** claude-code-voice-bridge: set at upgrade for `/bridge` sockets (the engine-voice channel). */
  bridge?: true;
};

function send(ws: { send(data: string): number }, out: Envelope): void {
  // Outbound is validated against the frozen contract too (defence in depth).
  const check = parseEnvelope(out);
  if (check.kind !== "ok") {
    console.error("[daemon] refusing to send invalid outbound message", check);
    return;
  }
  ws.send(JSON.stringify(out));
}

const REDUCER_INPUT_TYPES = new Set(["session_start", "tool_result", "tool_cancel"]);

/** Engine's own tool planes that come and go: filled in by startDaemon (and the external agents). */
type EngineTools = { claudeCode?: ClaudeCodeTool; endConversation?: EndConversationTool; projects?: ProjectsTool };

/** With the external agents off no permission question can ever wait. */
const NO_QUESTION_WAITING = { waiting: false } as const;

/** What the external-agent feature adds to a running daemon; it exists only when switched on. */
interface ExternalAgents {
  bridge: ClaudeCodeBridge;
  approvals: VoiceApprovals;
  stop(): void;
}

/**
 * The external-agent feature: the Claude Code bridge's sink and fallback, voice approvals, the
 * project workers (registry, discovery, headless `claude`), the approval host and the brain's
 * Claude Code and project tools. startDaemon calls this only when the switch is on.
 */
function wireExternalAgents(o: {
  bridge: ClaudeCodeBridge;
  voiceHub: VoiceHub;
  dataDir: string;
  env: Record<string, string | undefined>;
  settingsFolder: () => string | null;
  engineTools: EngineTools;
}): ExternalAgents {
  const { bridge: claudeCodeBridge, voiceHub, dataDir, env } = o;
  // While a permission question waits for the user's answer, Claude's words are not spoken: the
  // model must not talk right before the user's "yes" (spec claude-code-voice-approvals).
  const voiceApprovals: VoiceApprovals = new VoiceApprovals({
    speak: (text, opts) => voiceHub.announce(text, opts),
    folder: (): string | undefined => projectWorkers.sessions.current()?.path,
  });
  const claudeSays = (text: string): AnnounceResult => quietWhileAsking(voiceApprovals, (t) => voiceHub.announce(t))(text);
  claudeCodeBridge.setSink(claudeSays);
  claudeCodeBridge.onChange(() => voiceHub.bridgeChanged());
  // claude-code-headless-voice: with no channel connected, turns go to a headless `claude -p`.
  // engine-master-agent: one headless worker per project, from the project registry.
  // claude-code-voice-approvals: its permission prompts are asked aloud; the next spoken turn answers.
  const projectWorkers = createProjectWorkers({
    dataDir,
    env,
    settingsFolder: o.settingsFolder,
    speak: (text) => void claudeSays(text),
    approvalConfig: (projectId): string | undefined => writeApproveMcpConfig(approvalHost, undefined, projectId),
  });
  const approvalHost: ApprovalHost = new ApprovalHost({
    dataDir,
    ask: (tool, input, signal, session): Promise<Decision> => voiceApprovals.ask(tool, input, signal, projectWorkers.askContext(session)),
  });
  claudeCodeBridge.setAnswerTaker(
    (text, startedAt) => voiceApprovals.answer(text, startedAt),
    () => voiceApprovals.waiting,
  );
  claudeCodeBridge.setFallback(projectWorkers.voiceFallback);
  // engine-claude-code-tool: the brain hands tasks to the project workers; reports are said when quiet.
  o.engineTools.claudeCode = new ClaudeCodeTool({ projects: projectWorkers.claudeProjects, voice: voiceHub, questionWaiting: () => voiceApprovals.waiting });
  o.engineTools.projects = projectWorkers.projectsTool;
  return {
    bridge: claudeCodeBridge,
    approvals: voiceApprovals,
    stop: () => {
      o.engineTools.claudeCode?.stop(); // engine-claude-code-tool: first, so a stopping runner starts no summary
      claudeCodeBridge.stop(); // claude-code-voice-bridge: close the channel socket
      voiceApprovals.cancel(); // claude-code-voice-approvals: a waiting question is denied
      approvalHost.stop();
    },
  };
}

/**
 * Start the daemon on the given port.
 *
 * @param port    - TCP port (0 = OS-assigned ephemeral port). Defaults to DAEMON_PORT.
 * @param provider - Optional AgentProvider override for testing. When omitted, the
 *                   production provider is selected by the LLM_PROVIDER env var via
 *                   buildInjector(). Tests inject a fake provider so they can drive
 *                   show_text envelopes without a real LLM key or network call.
 * @param memoryProvider - additive test/harness injection seam (mirrors provider?);
 *                   production uses buildMemoryProvider(). The demo harness injects
 *                   a SmartDistillerProvider over a scripted fake LLM endpoint so the full
 *                   flow runs deterministically without a live Anthropic key.
 * @param embeddingProvider - additive test/harness injection seam (mirrors provider?/
 *                   memoryProvider?; hybrid-retrieval chunk-03); production selects via
 *                   buildEmbeddingProvider(). Construction alone never touches the
 *                   filesystem/network — no test here risks a model download.
 * @param opts - settings and Phase 3a connector seams (see DaemonOptions).
 */
export function startDaemon(
  port: number = DAEMON_PORT,
  provider?: AgentProvider,
  memoryProvider?: MemoryProvider,
  embeddingProvider?: EmbeddingProvider | null,
  opts: DaemonOptions = {},
) {
  const dataDir = resolveDataDir();
  const store = new MemoryStore({ dataDir });
  const scanner = new RuleBasedScanner();
  const gate = new WriteGate(store, scanner);
  // hybrid-retrieval chunk-03 (spec §3.3 D3b): the write-observer -> drain.kick() wiring
  // is set up BEFORE any memory writes happen below (registerDistiller etc.), so a
  // distill-apply write also flows through the observer. embeddingProvider? ?? the
  // selector — mirrors the provider?/memoryProvider? seam idiom above. kick() debounces
  // via setTimeout, so this never fires synchronously from inside a write's tx.
  const embedding = embeddingProvider ?? buildEmbeddingProvider({ dataDir });
  const embeddingDrain = new EmbeddingDrain(store, embedding);
  store.setWriteObserver(() => embeddingDrain.kick());
  embeddingDrain.kick(); // startup drain (spec D3b trigger) — catches up on any backlog
  void embedding?.warmup?.(); // fire-and-forget; never blocks startup; downloads only if AGENTIC_EMBED_AUTODOWNLOAD=1
  // hybrid-retrieval chunk-04 (spec §3.5): the hybrid ranker consumes the embedding plane and is
  // injected into the store so the distiller's above-cap candidate-fetch uses it. Provider null
  // ⇒ lexical-only. Dormant-by-design below ALL_FACTS_CAP. (chunk-05 reuses `factRanker` for the
  // memory_search MemoryActionPort — construct once here.)
  const factRanker = new HybridRanker(store, embedding);
  store.setFactRanker(factRanker);
  const hatch = new Hatch(store, gate);
  const tokenStore = new TokenStore(dataDir);
  // ADR-0016 decision 3 DI seam: the port is constructed once and threaded into
  // buildInjector so the anthropic-api provider (if selected) can declare tools[]
  // and run the bounded memory-action tool loop. memoryActionsActive gates the
  // index.ts-side ordinal-map/prefix wiring below — on when the provider reports
  // it runs the memory-action loop (model supports tools AND the port is wired).
  // hybrid-retrieval chunk-05 (spec §3.6 D6a): reuse the SAME HybridRanker (constructed :102 for
  // the distiller) so memory_search runs over the identical hybrid legs. Ranker present ⇒
  // port.canSearch ⇒ memory_search declared in tools[] (D6d).
  const memoryActionPort = new MemoryActionPort(store, gate, scanner, factRanker);
  // T2.3a: the actual bound port (port=0 resolves after Bun.serve); read lazily by the
  // connector manager for its OAuth redirect URI.
  let boundPort: number = port === 0 ? DAEMON_PORT : port;
  // Phase 3a D1/D2: connectors (MCP servers). Lazy: nothing connects until a turn or the
  // settings panel needs it. The manager is also the brain's ConnectorToolPort (D3).
  const connectorStore =
    opts.connectors?.store ?? new ConnectorStore({ dataDir, secrets: createKeychainConnectorSecrets() });
  const connectorManager =
    opts.connectors?.manager ?? new ConnectorManager({ store: connectorStore, port: () => boundPort });
  const connectorsDeps = { tokenStore, store: connectorStore, manager: connectorManager, openLink: opts.openLink ?? openLinkMacOS };
  const env = opts.env ?? Bun.env;
  // The one place the external-agent switch is read (default OFF).
  const externalAgentsOn = opts.externalAgents ?? env.AGENTIC_EXTERNAL_AGENTS === "1";
  // engine-claude-code-tool: Engine's own tools, filled in once the Claude Code runner exists below
  // (external agents on only).
  // voice-end-conversation: end_conversation joins them once the VoiceHub exists.
  // engine-master-agent: plus the project tools (list, open in an IDE), shown when Claude Code is installed.
  const engineTools: EngineTools = {};
  // Rituals, commitments and background prep (spec rituals-and-commitments).
  const ritualStore = new SqliteRitualStore({ dataDir });
  const ritualsNow = opts.ritualsNow ?? Date.now;
  // Ritual and reminder offers go to opts.proactivity (tests) or the speak-first service built below.
  const speakFirstRef: { port?: ProactivityPort } = {};
  const proactivity = (): ProactivityPort => opts.proactivity ?? speakFirstRef.port ?? NO_PROACTIVITY;
  const prepWorker = new PrepWorker({
    store: ritualStore,
    model: () => {
      try {
        return opts.brainModel ?? createRoleModelClient("brain", { env });
      } catch (err) {
        console.error("[rituals] no brain model for prep:", err instanceof Error ? err.message : "non-Error thrown");
        return undefined;
      }
    },
    permission: () => settingsStore.get().proactivity.prepare,
    proactivity,
    now: ritualsNow,
  });
  const kickPrep = (): void => void prepWorker.kick();
  const ritualTools = new RitualTools({ store: ritualStore, onPrepQueued: kickPrep, now: ritualsNow });
  const ritualScheduler = new RitualScheduler({
    store: ritualStore,
    proactivity,
    now: ritualsNow,
    ...(opts.ritualsTickMs !== undefined ? { tickMs: opts.ritualsTickMs } : {}),
  });
  const ritualsDeps = { store: ritualStore, tokenStore, onChange: kickPrep, now: ritualsNow };
  const enginePlanes = (): EngineToolPort[] => [
    ...(engineTools.projects && engineTools.claudeCode?.tools().length ? [engineTools.projects] : []),
    ...(engineTools.claudeCode ? [engineTools.claudeCode] : []),
    ...(engineTools.endConversation ? [engineTools.endConversation] : []),
    ritualTools,
  ];
  const engineToolPort: EngineToolPort = {
    tools: () => enginePlanes().flatMap((p) => p.tools()),
    handles: (name) => enginePlanes().some((p) => p.handles(name)),
    call: (name, input, turn) =>
      enginePlanes().find((p) => p.handles(name))?.call(name, input, turn) ??
      Promise.resolve({ content: JSON.stringify({ ok: false, error: "not ready" }) }),
    promptSection: (threadId, tools) => ritualTools.promptSection(threadId, tools),
  };
  // Rebuilt when saved settings change the agent or a model (see the settings subscription).
  const buildProvider = (): AgentProvider =>
    provider ??
    (opts.brainModel
      ? createBrainProvider({ modelClient: opts.brainModel, memoryActionPort, connectorToolPort: connectorManager, engineToolPort })
      : buildInjector(env, { memoryActionPort, connectorToolPort: connectorManager, engineToolPort }));
  // Who answers: the model each built provider calls, for the turn trace ("mock": none).
  const trace = opts.trace ?? new TurnTrace({ dataDir });
  const providerModel = new WeakMap<AgentProvider, string | null>();
  const describeBrain = (p: AgentProvider): string | null => {
    if (p.id === "mock") return null;
    if (opts.brainModel) return `${opts.brainModel.ref.provider}:${opts.brainModel.ref.model}`;
    const t = roleTarget("brain", env);
    return t.configError ? `unconfigured (${t.configError})` : `${t.ref.provider}:${t.ref.model}${t.ref.endpoint ? `@${t.ref.endpoint}` : ""}`;
  };
  const buildTracedProvider = (): AgentProvider => {
    const p = buildProvider();
    providerModel.set(p, describeBrain(p));
    console.log(`[engine] who answers now: ${p.id === "mock" ? "OFFLINE TEST AGENT (mock)" : `${p.id} ${providerModel.get(p) ?? "?"}`}`);
    return p;
  };
  let activeProvider = buildTracedProvider();
  // ADR-0019 §3: a capability, not a provider id.
  let memoryActionsActive = activeProvider.supportsMemoryActions === true;
  // memoryProvider? — additive test/harness injection seam (mirrors provider?); production uses buildMemoryProvider().
  // Swappable: a memory-role change in Settings replaces the distiller without a restart.
  const memProvider = new SwappableMemoryProvider(memoryProvider ?? buildMemoryProvider({ env }));
  const hook = new ConsolidationHook(store);
  const { whenIdle } = registerDistiller(hook, store, memProvider, scanner);
  const lifecycle = new ThreadLifecycle(store, gate, memProvider, whenIdle);

  const isThreadLive = (id: string): boolean => (liveThreads.get(id) ?? 0) > 0;
  const memoryDeps = { hatch, store, tokenStore, isThreadLive };
  const settingsStore = opts.settings ?? new SettingsStore(dataDir);
  const secretStore = createSecretStore();
  const bootLayer = opts.bootLayer ?? { applied: [], overriddenByEnv: [] };
  /** The settings the running engine uses (updated live on every save). */
  let appliedSettings = settingsStore.get();
  /** Rebuild what reads the model config: the brain (agent, tools) and the memory role. */
  const rebuildModels = (): void => {
    activeProvider = buildTracedProvider();
    memoryActionsActive = activeProvider.supportsMemoryActions === true;
    if (!memoryProvider) memProvider.swap(buildMemoryProvider({ env }));
  };
  // A local brain gets tools when its server says the model can call them (models/tool-support.ts).
  // Not for an injected provider or model (tests, harnesses): those bring their own capability.
  const toolDetector =
    provider || opts.brainModel ? undefined : new BrainToolDetector({ env, onSupported: rebuildModels });
  toolDetector?.kick();
  // The voice models run on Apple silicon only, so downloads are offered only on macOS.
  const voiceModels =
    opts.voiceModels ??
    new VoiceModelLibrary({
      env: Bun.env,
      ...(process.platform === "darwin" ? { downloader: uvDownloader(Bun.env) } : {}),
      log: (l) => console.log(l),
    });
  const settingsDeps = {
    settings: settingsStore,
    // "Who answers" on the Model screen: what runs now and the last turns (no content).
    whoAnswers: () => ({ agent: activeProvider.id, brain: providerModel.get(activeProvider) ?? null }),
    recentTurns: () => trace.recent(),
    voiceEnabled: () => voiceHub.enabled,
    tokenStore,
    keyStatus: opts.keyStatus ?? keychainStatus,
    bootLayer,
    appliedSettings: () => appliedSettings,
    env,
    // A new key may be the one the running model was missing: build the clients again.
    onKeyStored: rebuildModels,
    // Key entry writes the Keychain, so it exists only where the Keychain does.
    setKey: opts.setKey ?? (process.platform === "darwin" ? (n: ApiKeyName, v: string) => secretStore.set(n, v) : undefined),
    voiceModels,
  };

  // voice-in-app-v1: `/voice` sockets (same token + Origin gates) are handled by the VoiceHub.
  // Models and reply language come from the settings store (read on each voice_start).
  const replyTap = new ReplyTap();
  const voiceOpts = voiceHubOptionsFromEnv(env);
  // claude-code-voice-bridge: one engine-voice channel at a time; its speech goes to the hub.
  // Only with the external-agent feature on: off, the hub has no bridge and nothing below exists.
  const claudeCodeBridge = externalAgentsOn ? new ClaudeCodeBridge() : undefined;
  const voiceHub = new VoiceHub({
    ...voiceOpts,
    replies: replyTap,
    ...(claudeCodeBridge ? { bridge: claudeCodeBridge } : {}),
    trace,
    settings: () => {
      const v = settingsStore.get().voice;
      return { stt: v.stt, tts: resolveTts(v.tts), replyLang: v.replyLanguage };
    },
  });
  const external = claudeCodeBridge
    ? wireExternalAgents({ bridge: claudeCodeBridge, voiceHub, dataDir, env, settingsFolder: () => settingsStore.get().claudeCode.folder, engineTools })
    : undefined;
  engineTools.endConversation = new EndConversationTool(voiceHub);
  // proactivity-speak-first (ADR-0022): the one way to reach the user unasked. Trigger sources
  // (the rituals scheduler, reminders, handoffs) call proactivity.offer(); it alone decides
  // between one polite spoken sentence and a silent card.
  const speakFirst = new Proactivity({
    settings: settingsStore,
    signals: opts.signals ?? defaultSignalSource(),
    // Never while a spoken yes/no for a Claude Code permission is pending (it would take the answer).
    voice: speakFirstVoice(voiceHub, external?.approvals ?? NO_QUESTION_WAITING),
  });
  speakFirstRef.port = speakFirst.port; // answers once the card is queued: a ritual tick never waits on the overlay
  const proactiveDeps = { proactivity: speakFirst, tokenStore };
  opts.onProactivity?.(speakFirst);
  // voice latency: load the voice models at start instead of on the first mic click.
  if (voiceHub.enabled && voiceOpts.prewarm) void voiceHub.prewarm();

  // Saved settings apply at once, no restart: the env names the model layer reads follow the
  // new settings (names the environment set itself keep winning), then the brain and the
  // memory role are built again. A turn already running finishes on the model it started with.
  const baseEnv = envBeforeSettings(env, bootLayer);
  let rebuildPending = false; // the last rebuild threw: try again on the next save
  const unsubscribeSettings = settingsStore.subscribe((next, prev) => {
    // A voice model downloads as soon as it is chosen, before the model rebuild below can throw
    // (installed, built-in, queued and downloading ones are left alone).
    const chosen = newlyChosenModels(next, prev);
    if (chosen.length > 0 && voiceModels.canDownload) {
      for (const id of chosen) voiceModels.request(id);
      console.log(`[voice-models] chosen in Settings, fetching if missing: ${chosen.join(", ")}`);
    }
    const changed = relayerSettings(next, prev, baseEnv, env);
    voiceHub.setEnabled(env["AGENTIC_VOICE"] === "1");
    if (rebuildPending || changed.some((k) => k !== "AGENTIC_VOICE")) {
      rebuildPending = true;
      rebuildModels();
      rebuildPending = false;
      toolDetector?.kick(); // a newly chosen local model: ask its server about tools
    }
    // Only after it all worked: if a rebuild throws (the store logs it), the view keeps
    // reporting restartRequired instead of claiming the change is in use.
    appliedSettings = next;
    if (changed.length > 0) console.log(`[settings] applied without a restart: ${changed.join(", ")}`);
  });
  /** Dismiss batches started by socket closes and not yet settled (see server.stop). */
  const pendingDismisses = new Set<Promise<unknown>>();
  // Memory audit 2026-12-10: distill a thread once it goes quiet, not only on dismiss (the overlay
  // keeps one thread open for as long as it runs). Tracked like a dismiss so a shutdown waits.
  const idleConsolidator = new IdleConsolidator(memoryIdleMsFromEnv(env), (threadId) =>
    trackPending(pendingDismisses, hook.consolidate([threadId])),
  );

  const server = Bun.serve<SocketData>({
    hostname: DAEMON_HOST,
    port,
    // Bun drops an HTTP request idle for longer than its default 10 s; the slow /connectors routes
    // (apps/call up to 45 s, check 20 s, oauth/start 15 s) must outlive their own deadlines.
    idleTimeout: DAEMON_HTTP_IDLE_TIMEOUT_S,
    // A route that throws: without this Bun prints the error itself, past the log guard.
    error: requestFailed,
    fetch(req, server) {
      const url = new URL(req.url);
      // DNS-rebinding guard: only 127.0.0.1 and localhost with the bound port are
      // allowed as Host headers (ADR-0013 Option B boundary).
      const hostOk = (): boolean => {
        const host = req.headers.get("host") ?? "";
        const p = (server.port ?? boundPort).toString();
        return host === `127.0.0.1:${p}` || host === `localhost:${p}`;
      };
      // Connectors HTTP surface (Phase 3a D6): Host guard here; token, Origin allowlist and
      // CORS inside (only the state-checked OAuth callback is tokenless).
      if (url.pathname === "/connectors" || url.pathname.startsWith("/connectors/")) {
        if (!hostOk()) return new Response("forbidden host", { status: 403 });
        return handleConnectorsHttp(req, url, connectorsDeps);
      }
      // Memory HTTP surface (ADR-0013): Host guard here; Origin allowlist, token and CORS inside.
      if (url.pathname.startsWith("/memory/")) {
        // DNS-rebinding guard: only 127.0.0.1 and localhost with the bound port are
        // allowed as Host headers.
        if (!hostOk()) return new Response("forbidden host", { status: 403 });
        return handleMemoryHttp(req, url, memoryDeps);
      }
      // Rituals HTTP surface: Host guard + Origin allowlist + bearer token (rituals/http-routes.ts).
      if (isRitualsPath(url.pathname)) {
        return handleRitualsHttp(req, server.port ?? boundPort, ritualsDeps);
      }
      // Settings HTTP surface: Host guard + Origin allowlist + bearer token (settings/http-routes.ts).
      if (isSettingsPath(url.pathname)) {
        return handleSettingsHttp(req, server.port ?? boundPort, settingsDeps);
      }
      // Speak-first outbox and card events: Host guard + Origin allowlist + bearer token (proactivity/http.ts).
      if (isProactivePath(url.pathname)) {
        return handleProactiveHttp(req, server.port ?? boundPort, proactiveDeps);
      }
      // ── WS upgrade path: token gate (layer 1) + origin gate (layer 2) ──
      // Token gate (spec §3.2, ADR-0003 p.5 un-deferred): verify the per-install
      // token presented as the Sec-WebSocket-Protocol subprotocol BEFORE upgrade.
      const proto = req.headers.get("sec-websocket-protocol");
      if (!tokenStore.verifyToken(proto)) {
        // Log origin + reason for audit; NEVER log the token value (spec §3.8, DoD #7).
        console.error("[daemon] WS upgrade rejected:", {
          origin: req.headers.get("origin"),
          reason: "bad-or-missing-token",
        });
        return new Response("Unauthorized", { status: 401 });
      }
      // claude-code-voice-bridge: `/bridge` is for the engine-voice channel, a local process that
      // Claude Code spawns. It sends NO Origin; any Origin (a browser page, even the overlay's own)
      // is refused here, so the browser-facing allowlist below never applies to this path.
      if (url.pathname === BRIDGE_WS_PATH) {
        if (!external) return new Response("Not found", { status: 404 }); // external agents off
        if (req.headers.has("origin")) return new Response("Forbidden origin", { status: 403 });
        if (server.upgrade(req, { data: { sessionIds: new Set<string>(), bridge: true } })) return undefined;
        return new Response("Upgrade failed", { status: 400 });
      }
      // Origin-allowlist gate (layer 2, interim CSWSH mitigation — ADR-0003 Amendment).
      if (!isOriginAllowed(req.headers.get("origin"))) {
        return new Response("Forbidden origin", { status: 403 });
      }
      // Echo the negotiated subprotocol on the 101 (RFC 6455 §4.1; browser drops
      // the connection if the daemon does not echo it back).
      // Bun echoes Sec-WebSocket-Protocol automatically when the client offered it —
      // DO NOT manually repeat it in `headers`; doing so causes a 1002 protocol error
      // (Bun detects the duplicate and closes the connection). Verified by runtime probe.
      // voice-in-app-v1: path check AFTER both gates; a voice socket is tagged and never reaches
      // the frozen-protocol handler below. Voice off in Settings (read now, so a switch applies
      // live): no voice socket at all, like `/bridge` with its feature off.
      const voice = url.pathname === VOICE_WS_PATH;
      if (voice && !voiceHub.enabled) return new Response("Not found", { status: 404 });
      if (server.upgrade(req, {
        data: voice ? { sessionIds: new Set<string>(), voice: true } : { sessionIds: new Set<string>() },
      })) return undefined; // 101 Switching Protocols
      return new Response("Upgrade failed", { status: 400 });
    },
    websocket: {
      open(ws) {
        if (ws.data.voice) voiceHub.opened(ws); // voice-in-app-v1
        if (ws.data.bridge) external?.bridge.open(ws); // claude-code-voice-bridge
      },
      async message(ws, raw) {
        if (ws.data.voice) return voiceHub.message(ws, raw); // voice-in-app-v1
        if (ws.data.bridge) return external?.bridge.message(ws, raw); // claude-code-voice-bridge
        let json: unknown;
        try {
          json = JSON.parse(typeof raw === "string" ? raw : raw.toString());
        } catch {
          console.error("[daemon] non-JSON frame ignored");
          return; // never throw / crash
        }
        const parsed = parseEnvelope(json);
        if (parsed.kind !== "ok") {
          console.error("[daemon] inbound not in frozen contract:", parsed.kind);
          return; // graceful: unknown type / invalid body ignored, no crash
        }
        const msg = parsed.message;
        if (!REDUCER_INPUT_TYPES.has(msg.type)) return; // session_ack/tool_call/session_end inbound = no-op

        const inbound = msg as ProviderInput;
        // The provider this turn runs on, even if Settings swap it while the turn awaits; a
        // continuing session stays on the provider it started on.
        const turnProvider =
          (inbound.type === "session_start" ? undefined : sessionProviders.get(inbound.session_id)) ?? activeProvider;
        const turnMemoryActions = memoryActionsActive;
        // Still unknown (Ollama was not running yet)? Ask again; the answer serves the next turn.
        if (inbound.type === "session_start") toolDetector?.kick();

        // Resolve the durable thread for THIS turn BEFORE the provider runs.
        // session_start → from inbound.thread_id (or mint). Later turns →
        // via the session_id→thread_id binding recorded after the provider minted it.
        let turnThreadId: string | undefined;
        let priorState: ProviderSessionState | undefined;
        let hydratedCount = 0;
        if (inbound.type === "session_start") {
          const begin = await lifecycle.beginTurn(inbound);
          turnThreadId = begin.threadId;
          ws.data.activeThreadId = turnThreadId;
          idleConsolidator.cancel(turnThreadId); // talking again: distill once it is quiet
          // CM-03: remember this thread so close(ws) can dismiss every active thread
          // on the connection (not just the last one).
          // thread-forget 2e (chunk-02 review MAJOR-1): `!ws.data.closed` guards against the
          // stranded-refcount race — close(ws) can run its decrement loop to completion WHILE
          // this handler was suspended above (inside beginTurn's await), landing here AFTER
          // close() already ran. Skip BOTH the touched.add and the increment in that case —
          // a socket that already closed must never strand a refcount.
          if (turnThreadId && !ws.data.closed) {
            const touched = (ws.data.touchedThreadIds ??= new Set<string>());
            // Increment ONLY on FIRST bind of this thread by this socket (Set dedupes; guard prevents a
            // same-socket double-count). Refcount because two sockets can adopt one thread (§0.5).
            if (!touched.has(turnThreadId)) {
              touched.add(turnThreadId);
              liveThreads.set(turnThreadId, (liveThreads.get(turnThreadId) ?? 0) + 1);
            }
          }

          // 2c-02 (ADR-0016 decision 3): index the first-N `[remembered]` messages
          // and build the ordinal→factId map ONLY when the active provider consumes
          // the memory-action-tool capability (memoryActionsActive). Gated on
          // begin.injectedFactIds — the EXACT post-filter `live` slice retrieve()
          // injected this turn (never raw DB rows, never LLM-echoed ids — D3a/D3b).
          let priorMessages = begin.priorMessages;
          let memoryActionSlice: MemoryTurnSlice | undefined;
          if (turnMemoryActions && begin.injectedFactIds.length > 0) {
            const n = begin.injectedFactIds.length;
            priorMessages = priorMessages.map((m, idx) =>
              idx < n ? { ...m, content: withRememberedIndex(m.content, idx + 1) } : m,
            );
            memoryActionSlice = { threadId: turnThreadId, ordinalMap: buildOrdinalMap(begin.injectedFactIds) };
          } else if (turnMemoryActions) {
            // remember-with-no-target still needs a threadId for provenance.
            memoryActionSlice = { threadId: turnThreadId, ordinalMap: new Map() };
          }

          hydratedCount = priorMessages.length;
          // Hydrate the thread tail into the messages[] seam (provider.ts:5).
          // phase:"done"/session_id:"" are don't-cares on start — every provider
          // reads only `.messages`; the mock adapter maps a session_start to a
          // fresh reducer call regardless of this phase.
          // review FIX 2: attach the slice whenever it exists, even with EMPTY
          // priorMessages (a brand-new thread's first "remember X" — no injected
          // facts, no tail). Before this fix, `priorMessages.length === 0` dropped
          // the whole `priorState` (and with it `memoryActionSlice`, carrying the
          // REAL threadId) → the provider's `turnCtx.threadId` fell to the ""
          // defensive floor → provenance `"thread:"` + an invisible audit row
          // (ADR-0016 dec-4(e) audit-visibility guardrail + spec §3.9). Passing an
          // empty-`messages` state with the slice is behavior-neutral otherwise.
          priorState = (priorMessages.length || memoryActionSlice)
            ? {
                phase: "done",
                session_id: "",
                messages: priorMessages,
                rememberedCount: begin.injectedFactIds.length,
                ...(memoryActionSlice ? { memoryActionSlice } : {}),
              }
            : undefined;
        } else {
          priorState = sessions.get(inbound.session_id);
          turnThreadId = lifecycle.threadForSession(inbound.session_id);
        }

        // D-v2-08 inject log (env-gated): the ACTUAL prior context this turn hands
        // the agent — distinguishes "fact retrieved" from "fact present THIS turn".
        // A known-thread turn (turn 2+) shows the conversation tail with NO
        // [remembered] entries → the structural reason a follow-up recall misses.
        memDebug("inject", {
          threadId: turnThreadId,
          turnType: inbound.type,
          userText: previewStr(inbound.type === "session_start" ? (inbound.text ?? "") : ""),
          priorContext: (priorState?.messages ?? []).map((m) => ({
            role: m.role,
            preview: previewStr(m.content),
          })),
        });

        // The provider acks a session_start before its model call (overlay turn timer).
        // voice: the reply text streams to the voice session (speak the first sentence early).
        const tapId = inbound.type === "session_start" ? inbound.client_session_id : undefined;
        const turnStarted = Date.now();
        const result = await turnProvider.advance(priorState, inbound, {
          emitEarly: (env) => send(ws, env),
          ...(tapId && voiceHub.enabled ? { onReplyText: (ev: ReplyTextEvent) => replyTap.publish(tapId, ev) } : {}),
          ...(turnThreadId !== undefined && inbound.type === "session_start" ? { threadId: turnThreadId } : {}),
          ...(tapId ? { clientSessionId: tapId, ...(voiceHub.enabled ? { turnKept: () => voiceHub.turnKept(tapId) } : {}) } : {}),
        });

        // One entry per user turn (its first answer); a later step of the same turn (tool_result,
        // tool_cancel) is recorded only when it fails, so a failure is never hidden behind it.
        if (inbound.type === "session_start" || !result.ok) trace.record({
          kind: "answered",
          agent: turnProvider.id,
          model: providerModel.get(turnProvider) ?? null,
          ok: result.ok,
          ms: Date.now() - turnStarted,
          ...(result.modelCalls !== undefined ? { calls: result.modelCalls } : {}),
          ...(result.ok ? {} : { error: result.error.kind }),
        });
        if (!result.ok) {
          console.error("[daemon] provider typed error:", result.error);
        } else if (result.finalText) {
          // Length only: the reply can carry memory contents, and the packaged app keeps this
          // output in <dataDir>/logs/daemon.log (guardrail: no prompts/memory at info level).
          console.log(`[daemon] agent final text (${result.finalText.length} chars)`);
        }

        // The overlay may already hold an early ack, so the turn's envelopes (session_end)
        // must go out even if the bookkeeping below throws; otherwise it waits for its turn
        // timer. The failure is logged (message only, never turn content).
        try {
          const sid = result.nextState.session_id;
          if (sid) {
            // bindSession is called on every advance that returns a sid, but
            // hydratedCount is only meaningful on the session_start advance (the
            // first message of a session). For non-session_start messages, the
            // binding already exists (set during the session_start advance) and
            // we must NOT overwrite the stored hydratedCount with 0.
            if (turnThreadId && inbound.type === "session_start") lifecycle.bindSession(sid, turnThreadId, hydratedCount);
            if (result.nextState.phase === "done") {
              // ── §7.1 behavioral change: flush the turn to the durable thread,
              //    THEN drop RAM (was a bare sessions.delete(sid) at index.ts:70).
              const threadId = lifecycle.threadForSession(sid) ?? turnThreadId;
              if (threadId) {
                lifecycle.endTurn(threadId, sid, result.nextState.messages);
                if (!ws.data.closed) idleConsolidator.touch(threadId); // a closed socket's dismiss distills it
              }
              sessions.delete(sid);
              sessionProviders.delete(sid);
            } else {
              sessions.set(sid, result.nextState);
              sessionProviders.set(sid, turnProvider);
              ws.data.sessionIds.add(sid);
            }
          }
        } catch (err) {
          console.error("[daemon] post-turn bookkeeping failed:", err instanceof Error ? `${err.name}: ${err.message}` : "non-Error thrown");
        }
        for (const out of result.outbound) send(ws, out);
      },
      async close(ws) {
        // thread-forget 2e (chunk-02 review MAJOR-1): FIRST statement, always. A message
        // handler invocation can still be suspended (parked inside beginTurn's await) when
        // this fires; setting the flag NOW — before anything else — lets that suspended
        // handler see it the moment it resumes, so it never strands a liveThreads refcount.
        ws.data.closed = true;
        if (ws.data.voice) return voiceHub.close(ws); // voice-in-app-v1
        if (ws.data.bridge) return external?.bridge.close(ws); // claude-code-voice-bridge
        // ── S1 partial-turn flush (UNCHANGED): persist any in-flight turn's delta
        //    before dropping RAM, so the distiller (below) sees the final turn.
        for (const sid of ws.data.sessionIds) {
          const session = sessions.get(sid);
          const threadId = lifecycle.threadForSession(sid);
          if (session && threadId && session.messages.length > 0) {
            try {
              lifecycle.endTurn(threadId, sid, session.messages);
            } catch (err) {
              console.error("[daemon] partial-turn flush error on disconnect (sid:", sid, "):", err);
            }
          }
          sessions.delete(sid);
          sessionProviders.delete(sid);
          lifecycle.forgetSession(sid);
        }

        // §0.5 live-registry decrement — release EVERY thread this socket incremented. Fail-closed: a
        // missed decrement = a permanently-unerasable thread (annoying, not unsafe; §4 item 6), so this
        // runs unconditionally, independent of the dismiss batch below. Symmetric with the inc guard
        // (one inc per touched id ⇒ one dec per touched id). Module map is UUID-keyed → daemon-instance
        // safe (like `sessions`); a daemon restart clears it (fail-open on restart).
        for (const id of ws.data.touchedThreadIds ?? []) {
          const n = (liveThreads.get(id) ?? 0) - 1;
          if (n <= 0) liveThreads.delete(id);
          else liveThreads.set(id, n);
        }

        // ── CM-03: dismiss = close(ws). After the flush, consolidate EVERY active
        //    (not-yet-dismissed) thread on this connection (spec §3.2; ADR-0014 d.2).
        //    dismiss ⇒ persist + distill (ADR-0012): the thread is NOT deleted.
        //    v2-03 incremental: handler fires once with the batch; the distiller runs N
        //    independent per-thread incremental distills (§3.3 D-V3e).
        //    B1 discipline: the whole batch is non-fatal — log, never crash, never block
        //    cleanup. finally always records all ids so a failed batch never retry-loops.
        const toDismiss = [...(ws.data.touchedThreadIds ?? [])].filter(
          (id) => !ws.data.dismissedThreadIds?.has(id),
        );
        if (toDismiss.length > 0) {
          for (const id of toDismiss) idleConsolidator.cancel(id); // the dismiss below distills it
          try {
            // Tracked so a shutdown (SIGTERM on app quit) waits for this distill (server.stop below).
            await trackPending(pendingDismisses, hook.dismiss(toDismiss));
          } catch (err) {
            console.error("[daemon] batch dismiss error on close (non-fatal, threads:", toDismiss, "):", err);
          } finally {
            for (const id of toDismiss) {
              (ws.data.dismissedThreadIds ??= new Set<string>()).add(id);
            }
          }
        }
      },
    },
  });
  // T2.3a: update boundPort to the actual OS-assigned port (matters when port=0).
  // server.port is number | undefined per Bun types; port=0 always resolves to a real port.
  if (server.port !== undefined) boundPort = server.port;
  ritualScheduler.start();
  kickPrep(); // prep jobs queued before a restart
  // hybrid-retrieval chunk-03 (reviewer MINOR fix): wrap server.stop so a debounced
  // embeddingDrain.kick() timer never outlives the daemon. Bun's Server has no separate
  // teardown hook, so wrapping .stop() is the seam — every caller (tests + the real
  // process) already goes through it. Idempotent: drain.stop() clears at most one timer.
  const rawStop = server.stop.bind(server);
  server.stop = async (closeActiveConnections?: boolean): Promise<void> => {
    embeddingDrain.stop();
    idleConsolidator.stop(); // a pending idle distill is dropped; the closing sockets' dismiss distills
    ritualScheduler.stop();
    const prepDone = prepWorker.stop(); // a running prep finishes its model call; nothing new starts
    unsubscribeSettings();
    toolDetector?.stop();
    external?.stop();
    speakFirst.stop(); // proactivity-speak-first: no speech timer outlives the daemon
    voiceHub.stop(); // voice-in-app-v1: close voice sessions, kill the worker
    replyTap.clear();
    // Phase 3a D2: kill every connector child / close every MCP session with the daemon.
    await Promise.all([connectorManager.closeAll(), rawStop(closeActiveConnections)]);
    // Closing the sockets starts each one's dismiss (persist + distill, ADR-0012); a process
    // exit right after stop() must not cut it off.
    await settlePending(pendingDismisses);
    await prepDone;
    ritualStore.close();
  };
  return server;
}

if (import.meta.main && Bun.argv.includes(APPROVE_SERVER_FLAG)) {
  // The compiled daemon is also engine_approve's executable (approvals.ts approveServerArgs).
  runApproveServer();
} else if (import.meta.main && Bun.argv.includes(ENGINE_EXAMPLES_FLAG)) {
  // The compiled daemon (packaged app) is also the "Engine examples" MCP server's executable:
  // the catalog starts it with this flag (engine-examples-server.ts engineExamplesArgs).
  runEngineExamplesServer();
} else if (import.meta.main) {
  // Settings are a config layer under the environment (architecture §5): fill the env
  // names the model layer reads before anything builds a model client.
  // First: every console line from here on is redacted, and daemon.log is capped (log-guard.ts).
  installLogGuard({
    dataDir: resolveDataDir(),
    appendMode: Bun.env.AGENTIC_DAEMON_LOG_APPEND === "1",
    onlyIfFd: 1,
    maxLogBytes: maxLogBytesFromEnv(Bun.env.AGENTIC_DAEMON_LOG_MAX_BYTES),
    stamp: () => new Date().toISOString(),
  });
  installCrashHandlers();
  const settings = new SettingsStore(resolveDataDir());
  const bootLayer = applySettingsUnderEnv(settings.get(), Bun.env);
  if (bootLayer.overriddenByEnv.length > 0) {
    console.log(`[settings] environment overrides settings for: ${bootLayer.overriddenByEnv.join(", ")}`);
  }
  const port = parseDaemonPort(Bun.env.AGENTIC_DAEMON_PORT) ?? DAEMON_PORT;
  const server = startDaemon(port, undefined, undefined, undefined, { settings, bootLayer });
  // Bundled in the Mac app as a sidecar: end with the app (see lifecycle.ts).
  const shutdown = makeShutdown({ stop: () => server.stop(true), exit: (code) => process.exit(code) });
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  // Printed only once the signal handlers are in place: whoever waits for this line (the app,
  // the tests) may send SIGTERM the moment it appears, and that must be a clean shutdown.
  console.log(`[daemon] listening on ws://${server.hostname}:${server.port}`);
  const parentPid = parseParentPid(Bun.env.AGENTIC_PARENT_PID);
  if (parentPid !== null) watchParent({ parentPid, onGone: () => void shutdown("the app is gone") });
}
