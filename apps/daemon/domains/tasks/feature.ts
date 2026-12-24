import type { TaskMode } from "@agentic/contracts";
import { background, realPath, type Database, type HttpSurfaceBinding, type SandboxOpened } from "@agentic/kernel";
import type { ModelClient } from "../models/index.js";
import type { ProactivityPort } from "../proactivity/index.js";
import type { EngineToolPort } from "../providers/index.js";
import { answerRoute } from "./answer-route.js";
import { BypassDoor } from "./bypass-door.js";
import { visibleText } from "./card.js";
import { commandTool } from "./command-tool.js";
import { continueRoute, messageRoute, refusal, stopRoute } from "./control-routes.js";
import { ConversationTools } from "./conversation-tools.js";
import { fileTools } from "./file-tools.js";
import { Gate } from "./gate.js";
import { allGrants } from "./grants.js";
import { modeRoute, type ModeRouteDeps } from "./mode-route.js";
import { LocalSlot } from "./local-slot.js";
import { pageTool, type PageNet } from "./page-tool.js";
import { placeOf } from "./places.js";
import { gitIdentity, toolFoldersOf } from "./person-tools.js";
import { TaskRunner } from "./runner.js";
import { TaskStore, type Task } from "./store.js";
import { taskPrompt } from "./task-prompt.js";
import { TaskServers } from "./task-servers.js";
import { TaskWork } from "./task-work.js";
import { listRoute, taskRow, viewRoute } from "./view-routes.js";

export interface TasksDeps {
  db: Database;
  home: string;
  dataDir: string;
  mode: () => TaskMode;
  saveMode: ModeRouteDeps["save"];
  model: (modelRef: string | null, taskId?: string) => ModelClient | undefined;
  knowsModel: (modelRef: string) => boolean;
  spent: (taskId: string) => { usd: number | null; unknown: number };
  allowTool: (connectorId: string, tool: string) => Promise<void>;
  proactivity: () => ProactivityPort;
  openSandbox: () => Promise<SandboxOpened>;
  net?: PageNet;
  now?: () => number;
}

export interface Tasks {
  tools: EngineToolPort;
  routes: HttpSurfaceBinding<"tasks">;
  conversationTurn: () => () => void;
  modeChanged: () => void;
  start: () => void;
  stop: () => Promise<void>;
}

const inOneSentence = (title: string): string => visibleText(title).replace(/[.!?…]+(?=\s)/gu, "");

const NEWS: Partial<Record<Task["status"], string>> = { waiting: "needs your answer", done: "is ready", failed: "did not finish" };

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

  const gate = new Gate({ store, mode, around: () => ({ home, dataDir }) });
  const slot = new LocalSlot();
  const tools = [...fileTools({ store, home }), pageTool(deps.net)];
  const work = new TaskWork(dataDir.path, () => gitIdentity(home));
  let opening: Promise<SandboxOpened> | undefined;
  const sandbox = (): Promise<SandboxOpened> => (opening ??= work.clean().then(deps.openSandbox));
  const servers = new TaskServers();
  const toolFolders = (): string[] => toolFoldersOf(realPath(home) ?? home, dataDir.path);
  const bypass = new BypassDoor({ mode, home, toolFolders });
  const commands = { store, home, work, servers, mode, bypass, toolFolders };
  const tell = (task: Task): void => {
    const news = NEWS[task.status];
    if (news === undefined) return;
    const text = `“${inOneSentence(task.title)}” ${news}`;
    background(deps.proactivity().offer({ trigger: { kind: "task", id: task.id, label: "Background tasks", muteKey: "all" }, text }), "tasks");
  };
  const runner = new TaskRunner({
    store,
    gate,
    slot,
    now,
    tools: async () => [...tools, commandTool(await sandbox(), commands)],
    system: () => taskPrompt(now()),
    model: (task) => deps.model(task.modelRef, task.id),
    onChange: tell,
    onEnd: (id) => background(servers.stop(id), "tasks"),
  });
  const cost = (id: string): { usd: number | null; unknownCalls: number } => {
    const { usd, unknown } = deps.spent(id);
    return { usd, unknownCalls: unknown };
  };
  const view = { store, mode, cost, pausedBy: (id: string) => runner.pausedBy(id) };
  const row = (id: string): ReturnType<typeof taskRow> => taskRow(view, store.task(id)!);
  const control = { store, runner, row, knowsModel: deps.knowsModel };

  return {
    tools: new ConversationTools({
      store,
      runner,
      mode,
      modelProblem: () => {
        const model = deps.model(null);
        return model === undefined ? "connection" : model.capabilities.tools ? undefined : "model";
      },
    }),
    routes: {
      routes: {
        "tasks.list": listRoute(view),
        "tasks.mode": modeRoute({ save: deps.saveMode, allowedFolders: () => allGrants(store.db).length }),
        "tasks.view": viewRoute(view),
        "tasks.answer": answerRoute({ gate, row, allowTool: deps.allowTool, onAnswered: (id) => runner.wake(id), now }),
        "tasks.stop": stopRoute(control),
        "tasks.continue": continueRoute(control),
        "tasks.message": messageRoute(control),
      },
      fallback: (_req, { pathKnown }) => (pathKnown ? Response.json({ error: "method_not_allowed" }, { status: 405 }) : refusal("not_found")),
    },
    modeChanged: () => background(bypass.modeChanged(), "tasks"),
    conversationTurn: () => slot.conversationTurn(),
    start: () => {
      background(sandbox(), "tasks");
      runner.recover();
    },
    stop: async () => {
      await runner.close();
      await servers.stopAll();
      await opening;
    },
  };
}
