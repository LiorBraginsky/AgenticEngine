import { defaultSignalSource, proactiveRoutes, Proactivity, type ProactivityPort, type SignalSource, speakFirstVoice } from "../domains/proactivity/index.js";
import { background, createRouter, openSandbox, serve, TokenStore, Upgrade } from "@agentic/kernel";
import { type AgentProvider, askedFor, buildInjector, canBeTakenBack, createBrainProvider, type EngineToolPort, OutsideText, RuleTool, whatItDoes } from "../domains/providers/index.js";
import { BLOCK_CHARS_MAX, buildEmbeddingProvider, buildMemoryProvider, ConsolidationHook, ConversationPages, createSummaryModel, currentConversationId, DayRecords, type DayRecordsOptions, EmbeddingDrain, type EmbeddingProvider, EngineSays, FactsBlocks, Hatch, HybridRanker, IdleConsolidator, lastRepliesToSpeech, LOCAL_BLOCK_CHARS_MAX, MemoryActionPort, memoryIdleMsFromEnv, type MemoryProvider, memoryRoutes, MemoryStore, PageForgetter, PageKeeper, registerDistiller, recordSearch, RuleBasedScanner, type SummariesSetting, SwappableMemoryProvider, ThreadLifecycle, WriteGate } from "../domains/memory/index.js";
import { NO_PROACTIVITY, PrepWorker, RitualScheduler, ritualsRoutes, RitualTools, SqliteRitualStore } from "../domains/rituals/index.js";
import { billingOf, BrainToolDetector, createRoleModelClient, type ModelClient, ModelLedger, type ModelRef, ModelServer, parseModelRef, roleTarget, SPEECH_ADAPTERS, SpeechServices, subscriptionSignedIn } from "../domains/models/index.js";
import { ConnectorManager, ConnectorStore, connectorsRoutes, createKeychainConnectorSecrets, ENGINE_EXAMPLES_FLAG, openLinkMacOS, type OpenLinkFn, runEngineExamplesServer, TaskConnectors } from "../domains/connectors/index.js";
import { aiName, namesOf, applySettingsUnderEnv, envBeforeSettings, type KeyState, type LayerResult, newlyChosenModels, noLongerChosenModels, EngineModelLibrary, localServerLabel, MonthLimitsWatch, relayerSettings, voicePlan, RuleBook, SettingChanges, SettingsStore, VoiceConnections, voiceModelsNeeded, settingsRoutes, uvDownloader, uvLibraries, VoiceModelLibrary } from "../domains/settings/index.js";
import { createSecretStore, resolveSecret, type ApiKeyName, type SetResult } from "../domains/secrets/index.js";
import { askToAddLanguage, AddLanguageTool, DEFAULT_WORKER_SCRIPT, EndConversationTool, languageChangeKey, type LanguageWindow, ReplyTap, VoiceHub, type VoiceMoment, voiceHubOptionsFromEnv, voiceSample } from "../domains/voice/index.js";
import { APPROVE_SERVER_FLAG, ClaudeCodeBridge, runApproveServer } from "../domains/bridge/index.js";
import { type EngineTools, externalAgentSockets, NO_QUESTION_WAITING, wireExternalAgents } from "./features.js";
import { createTasks, type Tasks } from "../domains/tasks/index.js";
import { createScreen, SEE_SCREEN, type Screen } from "../domains/screen/index.js";
import { type FetchFn, homeDir, TurnTrace } from "@agentic/kernel";
import { onePort } from "./engine-planes.js";
import { pageNow } from "./page-now.js";
import { describeBrain } from "./who-answers.js";
import { installCrashHandlers, installLogGuard, maxLogBytesFromEnv } from "./log-guard.js";
import { makeShutdown, parseParentPid, settlePending, trackPending, watchParent } from "./lifecycle.js";

export const DAEMON_HTTP_IDLE_TIMEOUT_S = 60;

export function requestFailed(err: unknown): Response {
  console.error("[daemon] request failed:", err);
  return new Response("internal error", { status: 500 });
}

export { DAEMON_PORT } from "@agentic/contracts";
import { addedLanguages, DAEMON_PORT, HELD_GROUPS, type HeldGroup, parseDaemonPort, speakerOf, VOICE_PRINTS } from "@agentic/contracts";

import { openDataDir } from "@agentic/kernel";
import { createSocketHandlers, type SocketData } from "./conversation-socket.js";

const LAST_REPLIES = 5;

const envWithBrain = (env: Record<string, string | undefined>, modelRef: string | null): Record<string, string | undefined> =>
  modelRef === null ? env : { ...env, AGENTIC_MODEL_BRAIN: modelRef };

function keychainStatus(name: ApiKeyName): KeyState {
  const r = resolveSecret(name);
  if (r.ok) return "present";
  return r.reason === "missing" ? "missing" : r.reason === "acl_denied" ? "denied" : "unavailable";
}

export interface DaemonOptions {
  settings?: SettingsStore;
  trace?: TurnTrace;
  bootLayer?: LayerResult;
  env?: Record<string, string | undefined>;
  keyStatus?: (name: ApiKeyName) => KeyState;
  speechFetch?: FetchFn;
  setKey?: (name: ApiKeyName, value: string) => Promise<SetResult>;
  connectors?: { store: ConnectorStore; manager: ConnectorManager };
  openLink?: OpenLinkFn;
  voiceModels?: VoiceModelLibrary;
  modelServer?: ModelServer;
  brainModel?: ModelClient;
  signals?: SignalSource;
  onProactivity?: (port: ProactivityPort) => void;
  proactivity?: ProactivityPort;
  ritualsNow?: () => number;
  dayRecords?: Partial<Pick<DayRecordsOptions, "model" | "now" | "timeZone" | "every">>;
  ritualsTickMs?: number;
  externalAgents?: boolean;
}

export function startDaemon(
  port: number = DAEMON_PORT,
  provider?: AgentProvider,
  memoryProvider?: MemoryProvider,
  embeddingProvider?: EmbeddingProvider | null,
  opts: DaemonOptions = {},
) {
  const dataDir = openDataDir();
  const store = new MemoryStore({ dataDir });
  const ledger = new ModelLedger(store.rawDb());
  const scanner = new RuleBasedScanner();
  const embedding = embeddingProvider ?? buildEmbeddingProvider({ dataDir });
  const pages = ConversationPages.open(store.rawDb(), () => store.purgeErasedText());
  const pageForgetter = pages === null ? undefined : new PageForgetter({ pages, store, embedding, setting: () => summariesSetting() });
  const gate = new WriteGate(store, scanner, (factId, fact) => background(pageForgetter?.forget(factId, fact), "memory"));
  const embeddingDrain = new EmbeddingDrain(store, embedding);
  store.setWriteObserver(() => embeddingDrain.kick());
  store.periodRecords?.onSaved(() => embeddingDrain.kick());
  embeddingDrain.kick();
  embedding?.onReady?.(() => embeddingDrain.kick());
  background(embedding?.warmup?.(), "embedding");
  const factRanker = new HybridRanker(store, embedding);
  store.setFactRanker(factRanker);
  const hatch = new Hatch(store, gate);
  const tokenStore = new TokenStore(dataDir);
  const memoryActionPort = new MemoryActionPort(store, gate, scanner, factRanker, { endedTasks: (fromMs, toMs) => endedTasks(fromMs, toMs) });
  let boundPort: number = port === 0 ? DAEMON_PORT : port;
  const connectorStore =
    opts.connectors?.store ?? new ConnectorStore({ dataDir, secrets: createKeychainConnectorSecrets() });
  const connectorManager =
    opts.connectors?.manager ?? new ConnectorManager({ store: connectorStore, port: () => boundPort });
  const connectorsDeps = { store: connectorStore, manager: connectorManager, openLink: opts.openLink ?? openLinkMacOS };
  const env = opts.env ?? Bun.env;
  const externalAgentsOn = opts.externalAgents ?? env.AGENTIC_EXTERNAL_AGENTS === "1";
  const engineTools: EngineTools = {};
  const ritualStore = new SqliteRitualStore({ dataDir });
  const ritualsNow = opts.ritualsNow ?? Date.now;
  const speakFirstRef: { port?: ProactivityPort } = {};
  const proactivity = (): ProactivityPort => opts.proactivity ?? speakFirstRef.port ?? NO_PROACTIVITY;
  const brainRef = (): ModelRef => opts.brainModel?.ref ?? roleTarget("brain", env).ref;
  const prepWorker = new PrepWorker({
    store: ritualStore,
    model: () => {
      try {
        return ledger.record(opts.brainModel ?? createRoleModelClient("brain", { env }), { activity: "ritual" });
      } catch (err) {
        console.error("[rituals] no brain model for prep:", err instanceof Error ? err.message : "non-Error thrown");
        return undefined;
      }
    },
    permission: () => settingsStore.get().proactivity.prepare,
    waits: () => tasksWait(brainRef()),
    proactivity,
    now: ritualsNow,
  });
  const kickPrep = (): void => prepWorker.kickInBackground();
  const ritualTools = new RitualTools({ store: ritualStore, onPrepQueued: kickPrep, now: ritualsNow });
  const ritualScheduler = new RitualScheduler({
    store: ritualStore,
    proactivity,
    now: ritualsNow,
    ...(opts.ritualsTickMs !== undefined ? { tickMs: opts.ritualsTickMs } : {}),
  });
  const ruleBook = new RuleBook({
    dataDir,
    onRemoved: (text) => store.recordForgottenFact(text),
  });
  const ruleTool = new RuleTool(ruleBook);
  const settingChanges = new SettingChanges();
  const outsideText = new OutsideText();
  const conversation = (): string => currentConversationId(store) ?? store.createThread();
  const currentConversation = (): string | null => currentConversationId(store);
  const ritualsDeps = { store: ritualStore, onChange: kickPrep, now: ritualsNow, conversation, currentConversation };
  const tasks = createTasks({
    db: store.rawDb(),
    home: homeDir(),
    dataDir,
    rules: () => ruleBook.rules(),
    mode: () => settingsStore.get().tasks.mode,
    saveMode: (mode) => settingsStore.save({ ...settingsStore.get(), tasks: { ...settingsStore.get().tasks, mode } }).ok,
    model: (modelRef, taskId) => {
      try {
        const asked = envWithBrain(env, modelRef);
        if (!opts.brainModel && roleTarget("brain", asked).configError !== undefined) return undefined;
        const client = opts.brainModel ?? createRoleModelClient("brain", { env: asked });
        return ledger.record(client, { activity: "task", ...(taskId === undefined ? {} : { taskId }) });
      } catch (err) {
        console.error("[tasks] no AI model:", err instanceof Error ? err.message : "non-Error thrown");
        return undefined;
      }
    },
    knowsModel: (modelRef) => parseModelRef(modelRef).ok && roleTarget("brain", envWithBrain(env, modelRef)).configError === undefined,
    spent: (taskId) => ledger.spentOnTask(taskId),
    planConsent: () => settingsStore.get().planConsent,
    overLimit: ({ ref }) => tasksWait(ref),
    savePlanConsent: (signInId) => settingsStore.save({ ...settingsStore.get(), planConsent: signInId }).ok,
    connectors: new TaskConnectors(connectorStore, connectorManager),
    serverLabel: localServerLabel,
    aiName,
    aiNames: (modelRef) => ({ ...namesOf(modelRef, settingsStore.get().myModels), local: roleTarget("brain", envWithBrain(env, modelRef)).ref.local === true }),
    keyMissing: (modelRef) => {
      const { secret } = roleTarget("brain", envWithBrain(env, modelRef));
      return secret !== null && (opts.keyStatus ?? keychainStatus)(secret) === "missing";
    },
    toolSupport: (modelRef) => toolDetector?.supportOf(envWithBrain(env, modelRef)) ?? Promise.resolve("no"),
    proactivity,
    says: new EngineSays(store, gate),
    openSandbox: () => openSandbox({ dataDir, enginePort: boundPort }),
  });
  const screen: Screen | undefined = createScreen({
    helper: env["AGENTIC_SCREEN_HELPER"],
    appPid: parseParentPid(env["AGENTIC_PARENT_PID"]),
    spoken: (clientSessionId) => voiceHub.spoken(clientSessionId),
  });
  connectorManager.approvals.switches = () => (screen ? [{ ...SEE_SCREEN, isOn: settingsStore.get().seeScreen !== false, turnOn: () => settingsStore.save({ ...settingsStore.get(), seeScreen: true }).ok }] : []);
  const judge = (): ModelClient => ledger.record(opts.brainModel ?? createRoleModelClient("brain", { env }), { activity: "conversation" });
  connectorManager.approvals.canBeTakenBack = canBeTakenBack(judge);
  connectorManager.approvals.whatItDoes = whatItDoes(judge);
  connectorManager.approvals.askedFor = askedFor(judge);
  connectorManager.approvals.work.onChange = (state) => screen?.controlled(state);
  const voiceMoment = (moment: VoiceMoment): void => {
    if (moment === "began") {
      connectorManager.approvals.work.speechBegan();
      return screen?.speechBegan();
    }
    if (moment === "said") return connectorManager.approvals.work.userSpoke();
    connectorManager.approvals.work.userSpoke();
    screen?.conversationOver();
  };
  const conversationOver = (): void => {
    connectorManager.approvals.work.end();
    screen?.conversationOver();
  };
  const endedTasks = (fromMs: number, toMs: number): ReturnType<Tasks["ended"]> => tasks?.ended(fromMs, toMs) ?? [];
  connectorStore.onRemoved((id) => tasks?.connectorRemoved(id));
  const enginePlanes = (): EngineToolPort[] => [
    ...(engineTools.projects && engineTools.claudeCode?.tools().length ? [engineTools.projects] : []),
    ...(engineTools.claudeCode ? [engineTools.claudeCode] : []),
    ...(engineTools.endConversation ? [engineTools.endConversation] : []),
    ...(engineTools.addLanguage ? [engineTools.addLanguage] : []),
    ...(tasks ? [tasks.tools] : []),
    ...(screen ? [screen.tools] : []),
    ritualTools,
    ruleTool,
  ];
  const engineToolPort = onePort(enginePlanes);
  const brainDeps = { memoryActionPort, connectorToolPort: connectorManager, engineToolPort, rules: () => ruleBook.rules(), automaticFacts: () => settingsStore.get().memory.facts, outsideText, ledger };
  const buildProvider = (): AgentProvider =>
    provider ??
    (opts.brainModel
      ? createBrainProvider({ modelClient: opts.brainModel, ...brainDeps })
      : buildInjector(env, brainDeps));
  const trace = opts.trace ?? new TurnTrace({ dataDir });
  const providerModel = new WeakMap<AgentProvider, string | null>();
  const buildTracedProvider = (): AgentProvider => {
    const p = buildProvider();
    providerModel.set(p, describeBrain(p, opts.brainModel?.ref, env));
    console.log(`[engine] who answers now: ${p.id === "mock" ? "OFFLINE TEST AGENT (mock)" : `${p.id} ${providerModel.get(p) ?? "?"}`}`);
    return p;
  };
  let activeProvider = buildTracedProvider();
  let memoryActionsActive = activeProvider.supportsMemoryActions === true;
  const memProvider = new SwappableMemoryProvider(memoryProvider ?? buildMemoryProvider({ env, ledger }));
  const hook = new ConsolidationHook(store);
  const { whenIdle } = registerDistiller(hook, store, memProvider, scanner, () => settingsStore.get().memory.facts === "on", () => memoryWaits());
  const summariesSetting = (): SummariesSetting => {
    const { summaries, since } = settingsStore.get().memory;
    return { on: summaries === "on", since };
  };
  const memoryModel = (): ModelClient => ledger.record(summaryModel(), { activity: "memory" });
  const pageKeeper = pages === null ? undefined : new PageKeeper({
    pages,
    scanner,
    setting: summariesSetting,
    ...(pageForgetter ? { forgetter: pageForgetter } : {}),
    ...opts.dayRecords,
    waits: () => memoryWaits(),
    model: memoryModel,
  });
  const localBrain = (): boolean => roleTarget("brain", env).ref.local === true;
  const lifecycle = new ThreadLifecycle(store, gate, memProvider, whenIdle, undefined, new FactsBlocks(() => (localBrain() ? LOCAL_BLOCK_CHARS_MAX : BLOCK_CHARS_MAX)), (threadId) => pageKeeper?.forTurn(threadId), recordSearch({ store, embedding, setting: () => ({ ...summariesSetting(), ...(localBrain() ? { on: false } : {}) }) }));

  const now = pageNow(pages, currentConversation, () => summariesSetting().on);
  const memoryDeps = { hatch, store, tokenStore, now, recalledFacts: (id: string) => lifecycle.recalledFacts(id), rememberedFacts: (id: string) => lifecycle.rememberedFacts(id) };
  const settingsStore = opts.settings ?? new SettingsStore(dataDir);
  const tellScreen = (now: ReturnType<typeof settingsStore.get>): void => {
    screen?.see(now.seeScreen !== false);
    screen?.dress(now.appearance);
  };
  tellScreen(settingsStore.get());
  const secretStore = createSecretStore();
  const bootLayer = opts.bootLayer ?? { applied: [], overriddenByEnv: [] };
  let appliedSettings = settingsStore.get();
  const rebuildModels = (): void => {
    activeProvider = buildTracedProvider();
    memoryActionsActive = activeProvider.supportsMemoryActions === true;
    if (!memoryProvider) memProvider.swap(buildMemoryProvider({ env, ledger }));
  };
  const toolDetector =
    provider || opts.brainModel ? undefined : new BrainToolDetector({ env, onSupported: rebuildModels });
  toolDetector?.kick();
  const voiceModels =
    opts.voiceModels ??
    new VoiceModelLibrary({
      env: Bun.env,
      ...(process.platform === "darwin" ? { downloader: uvDownloader(Bun.env), libraries: uvLibraries(Bun.env, DEFAULT_WORKER_SCRIPT) } : {}),
      log: (l) => console.log(l),
    });
  const modelServer =
    opts.modelServer ?? new ModelServer({ program: Bun.env["AGENTIC_MODEL_SERVER"] || undefined, modelsDir: `${dataDir}/models/engine`, log: (l) => console.log(l) });
  modelServer.ensure();
  const engineModels = new EngineModelLibrary({ server: modelServer, modelsDir: `${dataDir}/models/engine`, log: (l) => console.log(l) });
  const keyStatus = opts.keyStatus ?? keychainStatus;
  const voiceServices = new VoiceConnections({
    speech: new SpeechServices({ adapters: SPEECH_ADAPTERS, ledger, ...(opts.speechFetch ? { fetch: opts.speechFetch } : {}) }),
    settings: () => settingsStore.get(),
    keyStatus,
  });
  const settingsDeps = {
    voiceServices,
    settings: settingsStore,
    rules: ruleBook,
    changes: settingChanges,
    engineModels,
    whoAnswers: () => ({ agent: activeProvider.id, brain: providerModel.get(activeProvider) ?? null }),
    recentTurns: () => trace.recent(),
    usage: (from: number) => {
      const usage = ledger.usage(from);
      return usage && { ...usage, paid: HELD_GROUPS.filter(groupPaid) };
    },
    speechModels: () => voiceHub.speechModels(),
    voiceEnabled: () => voiceHub.enabled,
    voiceHealth: () => voiceHub.voiceHealth(),
    retryVoice: (model: string) => {
      const retried = voiceHub.retryFallback(model, voiceModels.settled());
      const needed = [...voiceModelsNeeded(settingsStore.get()), ...voiceModels.helpers().map((h) => h.id)];
      if (!retried && needed.includes(model)) voiceHub.warmAfter(voiceModels.settled());
      return retried;
    },
    tokenStore,
    keyStatus,
    signedIn: subscriptionSignedIn,
    bootLayer,
    appliedSettings: () => appliedSettings,
    env,
    onKeyStored: () => {
      rebuildModels();
      voiceHub.retryCloud();
    },
    setKey: opts.setKey ?? (process.platform === "darwin" ? (n: ApiKeyName, v: string) => secretStore.set(n, v) : undefined),
    voiceModels,
    localSample: (model: string, voice: string | undefined) => Promise.resolve(voiceSample(model, voice)),
  };

  const replyTap = new ReplyTap();
  const voiceOpts = voiceHubOptionsFromEnv(env);
  const brainThatAnswers = (): ModelClient | undefined => {
    if (activeProvider.id === "mock" || (!opts.brainModel && (provider || roleTarget("brain", env).configError !== undefined))) return undefined;
    try {
      return ledger.record(opts.brainModel ?? createRoleModelClient("brain", { env }), { activity: "conversation" });
    } catch (err) {
      console.error("[voice] no AI model to ask who a phrase is for:", err instanceof Error ? err.message : "non-Error thrown");
      return undefined;
    }
  };
  const languageWindow: LanguageWindow = {
    ask: (lang) => askToAddLanguage(lang, {
      voice: () => settingsStore.get().voice,
      save: (voice) => settingsStore.save({ ...settingsStore.get(), voice }).ok,
      cloudHears: () => voiceHub.plan.cloudHears === true,
      absent: (model) => voiceModels.canDownload && voiceModels.absent([model]).length > 0,
      fetch: (model) => {
        if (!voiceModels.request(model)) return;
        voiceHub.warmAfter(voiceModels.settled());
        background(voiceHub.fetchingTold(model, voiceModels.settled()), "voice");
      },
      propose: (change) => settingChanges.propose(change),
    }),
    waits: (lang) => settingChanges.waits(languageChangeKey(lang)),
    close: (lang) => settingChanges.withdraw(languageChangeKey(lang)),
  };
  const claudeCodeBridge = externalAgentsOn ? new ClaudeCodeBridge() : undefined;
  const voiceHub = new VoiceHub({
    ...voiceOpts,
    replies: replyTap,
    ...(claudeCodeBridge ? { bridge: claudeCodeBridge } : {}),
    trace,
    onMoment: voiceMoment,
    ...(screen ? { cues: screen.cues } : {}),
    card: {
      waiting: (startedAt) => {
        const thread = currentConversation();
        return thread !== null && connectorManager.approvals.pending.waitsForWords(thread, startedAt);
      },
      isAnswer: (text) => connectorManager.approvals.pending.isAnswer(text),
    },
    ...(voiceModels.canDownload && (opts.voiceModels || voiceOpts.workerCommand === undefined) ? { absent: (ids: readonly string[]) => voiceModels.absent(ids) } : {}),
    cloud: voiceServices,
    brain: brainThatAnswers,
    lastWords: () => {
      const thread = currentConversation();
      return thread === null ? undefined : store.readThreadTail(thread, 6).findLast((m) => m.role === "user")?.content;
    },
    lastReplies: () => lastRepliesToSpeech(store, LAST_REPLIES),
    languageWindow,
    settings: () => {
      const v = settingsStore.get().voice;
      const plan = voicePlan(v);
      const gone = voiceServices.speaking() && voiceModels.canDownload ? voiceModels.absent(Object.values(plan.tts)) : [];
      const tts = Object.fromEntries(Object.entries(plan.tts).map(([lang, id]) => [lang, gone.includes(id) ? "macos-say" : id]));
      const speakers = Object.fromEntries(
        Object.values(tts).flatMap((model) => {
          const voice = speakerOf(v, model);
          return voice === undefined ? [] : [[model, voice]];
        }),
      );
      return { ...plan, tts, speakers, added: addedLanguages(v), replyLang: v.replyLanguage, speed: v.speed, silenceMinutes: v.silenceMinutes, ...(voiceServices.hearing() ? { cloudHears: true } : {}) };
    },
  });
  const external = claudeCodeBridge
    ? wireExternalAgents({ bridge: claudeCodeBridge, voiceHub, dataDir, env, settingsFolder: () => settingsStore.get().claudeCode.folder, engineTools })
    : undefined;
  engineTools.endConversation = new EndConversationTool(voiceHub);
  engineTools.addLanguage = new AddLanguageTool({
    get enabled() { return voiceHub.enabled; },
    added: () => addedLanguages(settingsStore.get().voice),
    window: languageWindow,
  });
  const speakFirst = new Proactivity({
    settings: settingsStore,
    signals: opts.signals ?? defaultSignalSource(process.platform),
    voice: speakFirstVoice(voiceHub, external?.approvals ?? NO_QUESTION_WAITING),
  });
  speakFirstRef.port = speakFirst.port;
  const paid = (ref: ModelRef): boolean => billingOf(ref) === "metered";
  const tasksWait = (ref: ModelRef): boolean => paid(ref) && limits.waits("task");
  const summaryModel = (): ModelClient => opts.dayRecords?.model?.() ?? createSummaryModel(env);
  const memoryWaits = (): boolean => limits.waits("memory") && paid(summaryModel().ref);
  const groupPaid = (group: HeldGroup): boolean => {
    if (group === "task") return [brainRef(), ...(tasks?.workingModels() ?? [])].some(paid);
    const { facts, summaries } = settingsStore.get().memory;
    return (facts === "on" || summaries === "on") && paid(summaryModel().ref);
  };
  const limits = new MonthLimitsWatch({
    settings: settingsStore,
    usage: (from) => ledger.usage(from),
    paid: groupPaid,
    tell: async ({ id, label, text, action }) => (await proactivity().offer({ trigger: { kind: "limit", id, label }, text, action })).delivered !== "dropped",
    free: (group) => {
      if (group === "task") return kickPrep();
      const monthAgo = new Date();
      const waited = store.threadsToDistill(new Date(monthAgo.getFullYear(), monthAgo.getMonth() - 1, 1).getTime());
      background(trackPending(pendingDismisses, hook.consolidate(waited)), "limits");
      if (dayRecords) background(dayRecords.kick(), "limits");
    },
  });
  ledger.onCounted(() => limits.check());
  const proactiveDeps = { proactivity: speakFirst };
  opts.onProactivity?.(speakFirst);
  if (voiceHub.enabled && voiceOpts.prewarm) background(voiceHub.prewarm(), "voice");
  const fetchVoicePrints = async (): Promise<void> => {
    if (!voiceModels.canDownload || voiceOpts.workerCommand !== undefined) return;
    await voiceModels.settled();
    if (!voiceHub.enabled || voiceModels.absent([VOICE_PRINTS.id]).length === 0) return;
    if (voiceModels.request(VOICE_PRINTS.id)) voiceHub.warmAfter(voiceModels.settled());
  };
  background(fetchVoicePrints(), "voice-models");

  const baseEnv = envBeforeSettings(env, bootLayer);
  let rebuildPending = false;
  const unsubscribeFacts = settingsStore.subscribe((next, prev) => {
    tellScreen(next);
    if (next.memory.facts === "on" && prev.memory.facts !== "on") store.startDistillingFromNow();
    if (next.memory.summaries !== prev.memory.summaries) pageKeeper?.settingChanged();
  });
  const unsubscribeSettings = settingsStore.subscribe((next, prev) => {
    tasks?.modeChanged();
    if (JSON.stringify(next.voice.cloud) !== JSON.stringify(prev.voice.cloud)) voiceHub.retryCloud();
    const resumed = voiceModels.choicesChanged(noLongerChosenModels(next, prev), voiceModelsNeeded(next));
    const turnedOn = next.voice.enabled && !prev.voice.enabled;
    const chosen = turnedOn ? voiceModelsNeeded(next) : newlyChosenModels(next, prev);
    if (chosen.length > 0 && voiceModels.canDownload) {
      for (const id of chosen) voiceModels.request(id);
      console.log(`[voice-models] chosen in Settings, fetching if missing: ${chosen.join(", ")}`);
    }
    if (resumed.length > 0 || (chosen.length > 0 && voiceModels.canDownload)) voiceHub.warmAfter(voiceModels.settled());
    const changed = relayerSettings(next, prev, baseEnv, env, settingsStore.modelsUnread());
    voiceHub.setEnabled(env["AGENTIC_VOICE"] === "1");
    if (addedLanguages(next.voice).join() !== addedLanguages(prev.voice).join()) {
      for (const lang of addedLanguages(next.voice)) settingChanges.withdraw(languageChangeKey(lang));
      background(voiceHub.languagesChanged(), "voice");
    }
    if (turnedOn) background(fetchVoicePrints(), "voice-models");
    if (rebuildPending || changed.some((k) => k !== "AGENTIC_VOICE")) {
      rebuildPending = true;
      rebuildModels();
      rebuildPending = false;
      toolDetector?.kick();
    }
    appliedSettings = next;
    tasks?.settingsChanged();
    if (changed.length > 0) console.log(`[settings] applied without a restart: ${changed.join(", ")}`);
  });
  const unsubscribeLimits = settingsStore.subscribe(() => limits.check());
  const pendingDismisses = new Set<Promise<unknown>>();
  const idleConsolidator = new IdleConsolidator(memoryIdleMsFromEnv(env), (threadId) =>
    trackPending(pendingDismisses, Promise.all([hook.consolidate([threadId]), pageKeeper?.quiet(threadId)]).then(() => {})),
  );

  const router = createRouter<SocketData>(
    {
      connectors: connectorsRoutes(connectorsDeps),
      memory: memoryRoutes(memoryDeps),
      rituals: ritualsRoutes(ritualsDeps),
      settings: settingsRoutes(settingsDeps),
      proactive: proactiveRoutes(proactiveDeps),
      ...(tasks ? { tasks: tasks.routes } : {}),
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
    idleTimeout: DAEMON_HTTP_IDLE_TIMEOUT_S,
    error: requestFailed,
    fetch(req, server) {
      const answer = router.handle(req, { hostPort: server.port ?? boundPort });
      if (!(answer instanceof Upgrade)) return answer;
      if (server.upgrade(req, { data: answer.data })) return undefined;
      return new Response("Upgrade failed", { status: 400 });
    },
    websocket: createSocketHandlers({
      voiceHub,
      external,
      lifecycle,
      idleConsolidator,
      ...(pageKeeper ? { pageKeeper } : {}),
      hook,
      pendingDismisses,
      toolDetector,
      replyTap,
      trace,
      providerModel,
      conversationTurn: () => tasks?.conversationTurn() ?? (() => {}),
      conversationOver,
      activeProvider: () => activeProvider,
      memoryActionsActive: () => memoryActionsActive,
    }),
  });
  if (server.port !== undefined) boundPort = server.port;
  const dayRecords = store.periodRecords && new DayRecords({
    records: store.periodRecords,
    scanner,
    setting: summariesSetting,
    endedTasks,
    ...opts.dayRecords,
    waits: memoryWaits,
    model: memoryModel,
  });
  dayRecords?.start();
  pageKeeper?.settingChanged();
  ritualStore.requeueInterruptedPreps();
  ritualScheduler.start();
  tasks?.start();
  limits.start();
  kickPrep();
  const rawStop = server.stop.bind(server);
  server.stop = async (closeActiveConnections?: boolean): Promise<void> => {
    embeddingDrain.stop();
    idleConsolidator.stop();
    ritualScheduler.stop();
    const prepDone = prepWorker.stop();
    const dayRecordsDone = dayRecords?.stop();
    const pageDone = pageKeeper?.stop();
    unsubscribeFacts();
    const tasksDone = tasks?.stop();
    unsubscribeSettings();
    unsubscribeLimits();
    limits.stop();
    toolDetector?.stop();
    external?.stop();
    speakFirst.stop();
    voiceHub.stop();
    screen?.stop();
    modelServer.stop();
    const downloadsDone = voiceModels.close();
    replyTap.clear();
    await Promise.all([connectorManager.closeAll(), rawStop(closeActiveConnections)]);
    await settlePending(pendingDismisses);
    await prepDone;
    await dayRecordsDone;
    await pageDone;
    await tasksDone;
    await downloadsDone;
    ritualStore.close();
  };
  return server;
}

export function main(): void {
  if (Bun.argv.includes(APPROVE_SERVER_FLAG)) {
    runApproveServer();
  } else if (Bun.argv.includes(ENGINE_EXAMPLES_FLAG)) {
    runEngineExamplesServer();
  } else {
    const dataDir = openDataDir();
    installLogGuard({
      dataDir,
      appendMode: Bun.env.AGENTIC_DAEMON_LOG_APPEND === "1",
      onlyIfFd: 1,
      maxLogBytes: maxLogBytesFromEnv(Bun.env.AGENTIC_DAEMON_LOG_MAX_BYTES),
      stamp: () => new Date().toISOString(),
    });
    installCrashHandlers();
    const settings = new SettingsStore(dataDir);
    const bootLayer = applySettingsUnderEnv(settings.get(), Bun.env, settings.modelsUnread());
    if (bootLayer.overriddenByEnv.length > 0) {
      console.log(`[settings] environment overrides settings for: ${bootLayer.overriddenByEnv.join(", ")}`);
    }
    const port = parseDaemonPort(Bun.env.AGENTIC_DAEMON_PORT) ?? DAEMON_PORT;
    const server = startDaemon(port, undefined, undefined, undefined, { settings, bootLayer });
    const shutdown = makeShutdown({ stop: () => server.stop(true), exit: (code) => process.exit(code) });
    process.on("SIGTERM", () => background(shutdown("SIGTERM"), "daemon"));
    process.on("SIGINT", () => background(shutdown("SIGINT"), "daemon"));
    console.log(`[daemon] listening on ws://${server.hostname}:${server.port}`);
    const parentPid = parseParentPid(Bun.env.AGENTIC_PARENT_PID);
    if (parentPid !== null) watchParent({ parentPid, onGone: () => background(shutdown("the app is gone"), "daemon") });
  }
}
