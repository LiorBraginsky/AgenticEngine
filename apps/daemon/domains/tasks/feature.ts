import { whyNoTasks, type MyModel, type TaskMode, type TaskModel, type ThinkingLevel } from "@agentic/contracts";
import { background, realPath, type Database, type HttpSurfaceBinding, type SandboxOpened } from "@agentic/kernel";
import { CONNECTOR_SHARE, fittingTools, type TaskConnectors } from "../connectors/index.js";
import { LOCAL_BUDGET_CHARS, type ModelClient, type ModelRef, type ToolSupport } from "../models/index.js";
import type { ProactivityPort } from "../proactivity/index.js";
import { type EngineToolPort, renderRules } from "../providers/index.js";
import { answerRoute } from "./answer-route.js";
import { BypassDoor } from "./bypass-door.js";
import { visibleText } from "./card.js";
import { commandTool } from "./command-tool.js";
import { connectorTools, type ConnectorsPort } from "./connector-tools.js";
import { continueRoute, messageRoute, refusal, stopRoute, thinkingRoute } from "./control-routes.js";
import { ConversationTools, failureOf } from "./conversation-tools.js";
import { fileTools } from "./file-tools.js";
import { folderRemoveRoute, foldersRoute } from "./folders-route.js";
import { Gate } from "./gate.js";
import { allGrants } from "./grants.js";
import { TaskLookUp } from "./look-up.js";
import { LocalSlot } from "./local-slot.js";
import { modeRoute, type ModeRouteDeps } from "./mode-route.js";
import { pageTool, type PageNet } from "./page-tool.js";
import { placeOf } from "./places.js";
import { gitIdentity, toolFoldersOf } from "./person-tools.js";
import { refKey } from "./model-answer.js";
import { MoveConsent } from "./move-consent.js";
import { usualModel, type UsualModel } from "./named-model.js";
import { type EngineSaysPort, TaskNews } from "./news.js";
import { answerPlan, planState } from "./plan-consent.js";
import { TaskRunner } from "./runner.js";
import { type EndedTask, TaskStore, type Task } from "./store.js";
import { readStepText } from "./texts.js";
import { taskPrompt } from "./task-prompt.js";
import { TaskServers } from "./task-servers.js";
import { TaskWork } from "./task-work.js";
import { alwaysSame, createThinksSame } from "./thinks-same.js";
import { type AiNames, cut, listRoute, shownModel, taskModel, taskRow, taskThinking, viewRoute } from "./view-routes.js";
import { webSearchTool } from "./web-search.js";
import { openFileRoute, openWrittenMacOS, type OpenWritten } from "./written-file.js";

export interface TasksDeps {
  db: Database;
  home: string;
  dataDir: string;
  rules: () => string;
  mode: () => TaskMode;
  saveMode: ModeRouteDeps["save"];
  thinking?: () => ThinkingLevel | undefined;
  model: (modelRef: string | null, taskId?: string) => ModelClient | undefined;
  knowsModel: (modelRef: string) => boolean;
  spent: (taskId: string) => { usd: number | null; unknown: number };
  planConsent: () => string | undefined;
  aiName: (ref: ModelRef) => string;
  aiNames: (modelRef: string) => AiNames;
  keyMissing: (modelRef: string) => boolean;
  myModels: () => readonly Pick<MyModel, "ref" | "tasks" | "paused">[];
  overLimit?: (client: ModelClient) => boolean;
  savePlanConsent: (signInId: string) => boolean;
  connectors: ConnectorsPort & Pick<TaskConnectors, "allow" | "away">;
  serverLabel: (endpoint: string) => string | undefined;
  toolSupport: (modelRef: string | null) => Promise<ToolSupport>;
  proactivity: () => ProactivityPort;
  says: EngineSaysPort;
  openSandbox: () => Promise<SandboxOpened>;
  openFile?: OpenWritten;
  net?: PageNet;
  now?: () => number;
}

export interface Tasks {
  tools: EngineToolPort;
  routes: HttpSurfaceBinding<"tasks">;
  conversationTurn: () => () => void;
  settingsChanged: () => void;
  workingModels: () => ModelRef[];
  connectorRemoved: (id: string) => void;
  ended: (fromMs: number, toMs: number) => EndedTask[];
  modeChanged: () => void;
  start: () => void;
  stop: () => Promise<void>;
}

const WORKING_MAX = 100;

const inOneSentence = (title: string): string => visibleText(title).replace(/[.!?…]+(?=\s)/gu, "");

const NEWS: Partial<Record<Task["status"], string>> = { waiting: "needs your answer", done: "is ready", failed: "did not finish" };
const NOT_ALLOWED = "was not allowed to finish";

function openStore(db: Database): TaskStore | undefined {
  try {
    const store = TaskStore.open(db);
    if (store === undefined) console.error("[tasks] off: a newer version of Engine wrote this database");
    return store;
  } catch (err) {
    console.error("[tasks] off:", err instanceof Error ? err.message : "non-Error thrown");
    return undefined;
  }
}

export function createTasks(deps: TasksDeps): Tasks | undefined {
  const { home, mode } = deps;
  const now = deps.now ?? Date.now;
  const store = openStore(deps.db);
  const dataDir = placeOf(realPath(deps.dataDir) ?? deps.dataDir, home);
  if (store === undefined || dataDir === undefined) return undefined;

  const gate = new Gate({ store, mode, around: () => ({ home, dataDir }), allowTool: (key, tool) => deps.connectors.allow(key, tool) });
  const slot = new LocalSlot();
  const tools = [...fileTools({ store, home, mode }), pageTool(deps.net)];
  const work = new TaskWork(dataDir.path, () => gitIdentity(home));
  let opening: Promise<SandboxOpened> | undefined;
  const sandbox = (): Promise<SandboxOpened> => (opening ??= work.clean().then(deps.openSandbox));
  const servers = new TaskServers();
  const toolFolders = (): string[] => toolFoldersOf(realPath(home) ?? home, dataDir.path);
  const bypass = new BypassDoor({ mode, home, toolFolders });
  const commands = { store, home, work, servers, mode, bypass, toolFolders };
  const offer = (task: Task, text: string): void =>
    background(deps.proactivity().offer({ trigger: { kind: "task", id: task.id, label: "Background tasks", muteKey: "all" }, text, action: { kind: "open_task", taskId: task.id, ...(task.status === "waiting" ? { asks: true as const } : {}) } }), "tasks");
  const stateLine = (task: Task, titleChars: number): string => `“${cut(inOneSentence(task.title), titleChars)}” ${store.endedNotAllowed(task) ? NOT_ALLOWED : NEWS[task.status]}`;
  const tell = (task: Task): void => (task.status === "waiting" ? offer(task, stateLine(task, Infinity)) : teller.poke());
  const models = (): TaskModel[] => {
    const main = deps.model(null);
    const stored = deps.myModels().map((m) => m.ref);
    const now = main === undefined ? [] : [refKey(main.ref)];
    const refs = new Set(now.some((ref) => stored.includes(ref)) ? stored : [...now, ...stored]);
    return [...refs].map((ref) => shownModel(deps, ref));
  };
  const named = { models, whyNot: (ref: string) => whyNoTasks(deps.myModels().find((m) => m.ref === ref)), client: (ref: string) => deps.model(ref), keyMissing: deps.keyMissing, toolSupport: deps.toolSupport };
  const thinksSame = createThinksSame(deps.model, now);
  const usual = (): UsualModel => usualModel(named, deps.model(null));
  const model = (task: Task): ModelClient | undefined => {
    if (task.modelRef !== null) return deps.model(task.modelRef, task.id);
    const now = usual();
    return typeof now === "string" ? undefined : deps.model(now.isMain ? null : now.ref, task.id);
  };
  const mayGoOn = (task: Task, asked: string | null = task.modelRef): boolean => {
    if (asked === null) return usual() !== "none_allowed";
    const unfinished = task.status !== "done" && store.step(task.id, 1)?.status === "done";
    return named.whyNot(asked) === undefined || (asked === task.modelRef && unfinished);
  };
  const wasLocal = (modelRef: string): boolean => {
    const client = deps.model(modelRef);
    return client === undefined ? modelRef.includes("@") : client.ref.local === true;
  };
  const move = new MoveConsent({ store, wasLocal, nameOf: deps.aiName });
  const hidden = new Map<string, string[]>();
  const runner = new TaskRunner({
    store,
    gate,
    slot,
    now,
    tools: async (task, signal, onlyFor) => {
      hidden.delete(task.id);
      const client = model(task);
      const own = [...tools, commandTool(await sandbox(), commands), ...(client === undefined ? [] : [webSearchTool(client)])];
      if (own.some((t) => t.def.name === onlyFor)) return own;
      const connected = await connectorTools(deps.connectors, signal, onlyFor);
      if (onlyFor !== undefined || client?.ref.local !== true) return [...own, ...connected];
      const steps = store.steps(task.id);
      const said = steps.filter((s) => s.kind === "user").map((s) => readStepText(s.input)?.text ?? "");
      const used = new Set(steps.flatMap((s) => s.name ?? []));
      const fitting = fittingTools(connected, [task.title, ...said].join("\n"), used, Math.min(task.contextChars ?? LOCAL_BUDGET_CHARS, LOCAL_BUDGET_CHARS) / CONNECTOR_SHARE);
      if (fitting.length < connected.length) hidden.set(task.id, connected.filter((t) => !fitting.includes(t)).map((t) => t.def.name));
      return [...own, ...fitting];
    },
    toolAway: (name) => deps.connectors.away(name),
    serverLabel: deps.serverLabel,
    toolSupport: (task) => deps.toolSupport(task.modelRef),
    keyMissing: deps.keyMissing,
    system: (task) => taskPrompt(now(), store.steps(task.id).findLast((s) => s.kind === "user")?.createdAt ?? task.createdAt, renderRules(deps.rules), hidden.get(task.id)),
    model,
    thinking: () => deps.thinking?.(),
    planConsent: deps.planConsent,
    move,
    overLimit: (task) => {
      const client = deps.overLimit && model(task);
      return client !== undefined && deps.overLimit?.(client) === true;
    },
    onChange: tell,
    onEnd: (id) => background(servers.stop(id), "tasks"),
  });
  const cost = (id: string): { usd: number | null; unknownCalls: number } => {
    const { usd, unknown } = deps.spent(id);
    return { usd, unknownCalls: unknown };
  };
  const view = { store, home, mode, cost, model, move, aiNames: deps.aiNames, thinking: () => deps.thinking?.(), thinksSame, pausedBy: (id: string) => runner.pausedBy(id), awayFrom: (id: string) => runner.awayFrom(id) };
  const row = (id: string): ReturnType<typeof taskRow> => taskRow(view, store.task(id)!);
  const staysHere = (task: Task): boolean => move.asks(task, deps.model(null));
  const teller = new TaskNews({
    store,
    says: deps.says,
    slot,
    model: (about) => {
      const client = deps.model(null);
      if (client !== undefined && deps.overLimit?.(client) === true) return undefined;
      if (about.some(staysHere)) return undefined;
      return planState(client, deps.planConsent()) === "free" ? client : undefined;
    },
    staysHere,
    rules: () => renderRules(deps.rules),
    failure: (task) => (task.reason === null ? undefined : failureOf(task.reason)),
    stateLine: (task, titleChars) => `${stateLine(task, titleChars)}.`,
    ended: offer,
    now,
  });
  const control = { store, runner, row, knowsModel: deps.knowsModel, mayGoOn: (id: string, asked?: string | null) => mayGoOn(store.task(id)!, asked) };

  return {
    tools: new ConversationTools({
      store,
      runner,
      lookUp: new TaskLookUp({ store, home, row: (task) => taskRow(view, task) }),
      mode,
      now,
      modelOf: (task) => taskModel(view, task),
      thinkingOf: (task) => {
        const model = taskModel(view, task);
        return model === undefined ? undefined : taskThinking(view, task, model);
      },
      thinksSame: async (ref) => alwaysSame(deps.model(ref)),
      named,
      usual,
      mayGoOn,
    }),
    routes: {
      routes: {
        "tasks.list": listRoute({ ...view, thinkSame: () => models().map((m) => m.ref).filter(thinksSame) }),
        "tasks.mode": modeRoute({ save: deps.saveMode, allowedFolders: () => allGrants(store.db).length }),
        "tasks.folders": foldersRoute(store.db),
        "tasks.folders-remove": folderRemoveRoute(store.db),
        "tasks.view": viewRoute(view),
        "tasks.answer": answerRoute({
          gate,
          row,
          onAnswered: (id) => runner.wake(id),
          plan: {
            answer: (id, request) => {
              const task = store.task(id);
              if (task !== undefined && request.answer !== "deny" && !mayGoOn(task)) return "not_offered";
              return (task && move.answer(task, model(task), request)) ?? answerPlan({ store, model, save: deps.savePlanConsent }, id, request);
            },
            changed: () => runner.planChanged(),
          },
          now,
        }),
        "tasks.stop": stopRoute(control),
        "tasks.continue": continueRoute(control),
        "tasks.thinking": thinkingRoute(control),
        "tasks.message": messageRoute(control),
        "tasks.open-file": openFileRoute({ store, home, row, open: deps.openFile ?? openWrittenMacOS }),
      },
      fallback: (_req, { pathKnown }) => (pathKnown ? Response.json({ error: "method_not_allowed" }, { status: 405 }) : refusal("not_found")),
    },
    modeChanged: () => background(bypass.modeChanged(), "tasks"),
    conversationTurn: () => slot.conversationTurn(),
    settingsChanged: () => {
      runner.planChanged();
      runner.limitChanged();
    },
    workingModels: () => [...new Set(store.tasks(["working"], WORKING_MAX).map((t) => t.modelRef))].flatMap((ref) => deps.model(ref)?.ref ?? []),
    connectorRemoved: (id) => {
      for (const taskId of gate.forgetConnector(id, now())) runner.wake(taskId);
    },
    ended: (fromMs, toMs) => store.endedBetween(fromMs, toMs),
    start: () => {
      background(sandbox(), "tasks");
      runner.recover();
      teller.poke();
    },
    stop: async () => {
      await runner.close();
      await teller.stop();
      await servers.stopAll();
      await opening;
    },
  };
}
