import { defaultSignalSource, proactiveRoutes, Proactivity, type ProactivityPort, type SignalSource, speakFirstVoice } from "../domains/proactivity/index.js";
import { createRouter, LOOPBACK_HOST, serve, TokenStore, Upgrade } from "@agentic/kernel";
import { type AgentProvider, buildInjector, createBrainProvider, type EngineToolPort } from "../domains/providers/index.js";
import { buildEmbeddingProvider, buildMemoryProvider, ConsolidationHook, currentConversationId, EmbeddingDrain, type EmbeddingProvider, Hatch, HybridRanker, IdleConsolidator, MemoryActionPort, memoryIdleMsFromEnv, type MemoryProvider, memoryRoutes, MemoryStore, registerDistiller, RuleBasedScanner, startActionRecordRetention, SwappableMemoryProvider, ThreadLifecycle, WriteGate } from "../domains/memory/index.js";
import { NO_PROACTIVITY, PrepWorker, RitualScheduler, ritualsRoutes, RitualTools, SqliteRitualStore } from "../domains/rituals/index.js";
import { BrainToolDetector, createRoleModelClient, type ModelClient, ModelServer, roleTarget } from "../domains/models/index.js";
import { ConnectorManager, ConnectorStore, connectorsRoutes, createKeychainConnectorSecrets, ENGINE_EXAMPLES_FLAG, openLinkMacOS, type OpenLinkFn, runEngineExamplesServer } from "../domains/connectors/index.js";
import { applySettingsUnderEnv, envBeforeSettings, type KeyState, type LayerResult, newlyChosenModels, EngineModelLibrary, relayerSettings, resolveTts, SettingsStore, settingsRoutes, uvDownloader, VoiceModelLibrary } from "../domains/settings/index.js";
import { createSecretStore, resolveSecret, type ApiKeyName, type SetResult } from "../domains/secrets/index.js";
import { EndConversationTool, ReplyTap, VoiceHub, voiceHubOptionsFromEnv } from "../domains/voice/index.js";
import { APPROVE_SERVER_FLAG, ClaudeCodeBridge, runApproveServer } from "../domains/bridge/index.js";
import { type EngineTools, externalAgentSockets, NO_QUESTION_WAITING, wireExternalAgents } from "./features.js";
import { TurnTrace } from "@agentic/kernel";
import { installCrashHandlers, installLogGuard, maxLogBytesFromEnv } from "./log-guard.js";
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

export const DAEMON_HOST = LOOPBACK_HOST; // loopback only (ADR-0003 p.3); the kernel's serve() fixes it
export { DAEMON_PORT } from "@agentic/contracts";
import { DAEMON_PORT } from "@agentic/contracts";

export { resolveDataDir } from "@agentic/kernel";
import { resolveDataDir } from "@agentic/kernel";
import { createSocketHandlers, type SocketData } from "./conversation-socket.js";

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
  /** Engine's own model server; production runs the program the app bundles (AGENTIC_MODEL_SERVER). */
  modelServer?: ModelServer;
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
  /** Test seam: the clock the action-record retention reads (at start and on each daily prune). */
  memoryNow?: () => number;
  /** Test seam: the repeating timer of the daily action-record prune; returns a cancel function. */
  memoryEvery?: (fn: () => void, ms: number) => () => void;
  /** Test seam: the rituals scheduler's tick interval (default 30 s). */
  ritualsTickMs?: number;
  /**
   * The external-agent feature (Claude Code bridge, headless workers, project discovery). OFF
   * until it has protection: when off it registers nothing. Omitted: on only when the env has
   * `AGENTIC_EXTERNAL_AGENTS=1`.
   */
  externalAgents?: boolean;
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
  // Records past their retention go at start and then once a day while the daemon runs.
  const stopRetention = startActionRecordRetention({ store, now: opts.memoryNow ?? Date.now, ...(opts.memoryEvery ? { every: opts.memoryEvery } : {}) });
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
  // ordinal-map/prefix wiring in conversation-socket.ts — on when the provider reports
  // it runs the memory-action loop (model supports tools AND the port is wired).
  // hybrid-retrieval chunk-05 (spec §3.6 D6a): reuse the SAME HybridRanker (constructed above for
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
  const connectorsDeps = { store: connectorStore, manager: connectorManager, openLink: opts.openLink ?? openLinkMacOS };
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
  // A ritual's run is bound to the one conversation (made here when there is none yet).
  const conversation = (): string => currentConversationId(store) ?? store.createThread();
  const currentConversation = (): string | null => currentConversationId(store);
  const ritualsDeps = { store: ritualStore, onChange: kickPrep, now: ritualsNow, conversation, currentConversation };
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

  const memoryDeps = { hatch, store, tokenStore, recalledFacts: (id: string) => lifecycle.recalledFacts(id), rememberedFacts: (id: string) => lifecycle.rememberedFacts(id) };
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
  // Engine's own local models: a server over <dataDir>/models/engine, started when it has a model.
  const modelServer =
    opts.modelServer ?? new ModelServer({ program: Bun.env["AGENTIC_MODEL_SERVER"] || undefined, modelsDir: `${dataDir}/models/engine`, log: (l) => console.log(l) });
  modelServer.ensure();
  const engineModels = new EngineModelLibrary({ server: modelServer, modelsDir: `${dataDir}/models/engine`, log: (l) => console.log(l) });
  const settingsDeps = {
    settings: settingsStore,
    engineModels,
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
    signals: opts.signals ?? defaultSignalSource(process.platform),
    // Never while a spoken yes/no for a Claude Code permission is pending (it would take the answer).
    voice: speakFirstVoice(voiceHub, external?.approvals ?? NO_QUESTION_WAITING),
  });
  speakFirstRef.port = speakFirst.port; // answers once the card is queued: a ritual tick never waits on the overlay
  const proactiveDeps = { proactivity: speakFirst };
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

  // The sockets: the main one (`/`; a path no route has is refused), `/voice` (voice-in-app-v1; off in
  // Settings: no voice socket at all, read on each upgrade) and `/bridge` (claude-code-voice-bridge:
  // the engine-voice channel, a local process with no Origin; bound only with external agents on).
  const router = createRouter<SocketData>(
    {
      connectors: connectorsRoutes(connectorsDeps),
      memory: memoryRoutes(memoryDeps),
      rituals: ritualsRoutes(ritualsDeps),
      settings: settingsRoutes(settingsDeps),
      proactive: proactiveRoutes(proactiveDeps),
      socket: {
        routes: {
          "socket.main": { data: () => ({ sessionIds: new Set<string>() }) },
          "socket.voice": { enabled: () => voiceHub.enabled, data: () => ({ sessionIds: new Set<string>(), voice: true }) },
          ...externalAgentSockets(external),
        },
      },
    },
    tokenStore,
  );

  const server = serve<SocketData>({
    port,
    // Bun drops an HTTP request idle for longer than its default 10 s; the slow /connectors routes
    // (apps/call up to 45 s, check 20 s, oauth/start 15 s) must outlive their own deadlines.
    idleTimeout: DAEMON_HTTP_IDLE_TIMEOUT_S,
    // A route that throws: without this Bun prints the error itself, past the log guard.
    error: requestFailed,
    // Every request goes through the one router (route table in @agentic/contracts): it checks
    // access and answers, or decides an upgrade, which is performed here.
    fetch(req, server) {
      const answer = router.handle(req, { hostPort: server.port ?? boundPort });
      if (!(answer instanceof Upgrade)) return answer;
      // Bun echoes the offered Sec-WebSocket-Protocol on the 101 itself (RFC 6455 §4.1): repeating
      // it in `headers` makes a duplicate, which Bun answers with a 1002 close.
      if (server.upgrade(req, { data: answer.data })) return undefined; // 101 Switching Protocols
      return new Response("Upgrade failed", { status: 400 });
    },
    websocket: createSocketHandlers({
      voiceHub,
      external,
      lifecycle,
      idleConsolidator,
      hook,
      pendingDismisses,
      toolDetector,
      replyTap,
      trace,
      providerModel,
      activeProvider: () => activeProvider,
      memoryActionsActive: () => memoryActionsActive,
    }),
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
    stopRetention(); // the daily action-record prune never outlives the daemon
    idleConsolidator.stop(); // a pending idle distill is dropped; the closing sockets' dismiss distills
    ritualScheduler.stop();
    const prepDone = prepWorker.stop(); // a running prep finishes its model call; nothing new starts
    unsubscribeSettings();
    toolDetector?.stop();
    external?.stop();
    speakFirst.stop(); // proactivity-speak-first: no speech timer outlives the daemon
    voiceHub.stop(); // voice-in-app-v1: close voice sessions, kill the worker
    modelServer.stop(); // Engine's own model server never outlives the daemon it belongs to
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

/** The process entry (index.ts runs it when started as the main module). */
export function main(): void {
  if (Bun.argv.includes(APPROVE_SERVER_FLAG)) {
    // The compiled daemon is also engine_approve's executable (approvals.ts approveServerArgs).
    runApproveServer();
  } else if (Bun.argv.includes(ENGINE_EXAMPLES_FLAG)) {
    // The compiled daemon (packaged app) is also the "Engine examples" MCP server's executable:
    // the catalog starts it with this flag (engine-examples-server.ts engineExamplesArgs).
    runEngineExamplesServer();
  } else {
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
}
