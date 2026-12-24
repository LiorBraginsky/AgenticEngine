import type { TaskMode } from "@agentic/contracts";
import { background, realPath, type Database, type HttpSurfaceBinding } from "@agentic/kernel";
import type { TaskConnectors } from "../connectors/index.js";
import type { ModelClient } from "../models/index.js";
import type { ProactivityPort } from "../proactivity/index.js";
import type { EngineToolPort } from "../providers/index.js";
import { answerRoute } from "./answer-route.js";
import { visibleText } from "./card.js";
import { connectorTools, type ConnectorsPort } from "./connector-tools.js";
import { continueRoute, messageRoute, refusal, stopRoute } from "./control-routes.js";
import { ConversationTools } from "./conversation-tools.js";
import { fileTools } from "./file-tools.js";
import { Gate } from "./gate.js";
import { allGrants } from "./grants.js";
import { LocalSlot } from "./local-slot.js";
import { modeRoute, type ModeRouteDeps } from "./mode-route.js";
import { pageTool, type PageNet } from "./page-tool.js";
import { placeOf } from "./places.js";
import { answerPlan } from "./plan-consent.js";
import { TaskRunner } from "./runner.js";
import { TaskStore, type Task } from "./store.js";
import { taskPrompt } from "./task-prompt.js";
import { listRoute, taskRow, viewRoute } from "./view-routes.js";
import { webSearchTool } from "./web-search.js";

export interface TasksDeps {
  db: Database;
  home: string;
  dataDir: string;
  mode: () => TaskMode;
  saveMode: ModeRouteDeps["save"];
  model: (modelRef: string | null, taskId?: string) => ModelClient | undefined;
  knowsModel: (modelRef: string) => boolean;
  spent: (taskId: string) => { usd: number | null; unknown: number };
  planConsent: () => string | undefined;
  savePlanConsent: (signInId: string) => boolean;
  connectors: ConnectorsPort & Pick<TaskConnectors, "allow">;
  proactivity: () => ProactivityPort;
  net?: PageNet;
  now?: () => number;
}

export interface Tasks {
  tools: EngineToolPort;
  routes: HttpSurfaceBinding<"tasks">;
  conversationTurn: () => () => void;
  settingsChanged: () => void;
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
  const tell = (task: Task): void => {
    const news = NEWS[task.status];
    if (news === undefined) return;
    const text = `“${inOneSentence(task.title)}” ${news}`;
    background(deps.proactivity().offer({ trigger: { kind: "task", id: task.id, label: "Background tasks", muteKey: "all" }, text }), "tasks");
  };
  const model = (task: Task): ModelClient | undefined => deps.model(task.modelRef, task.id);
  const runner = new TaskRunner({
    store,
    gate,
    slot,
    now,
    tools: async (task, signal) => {
      const client = model(task);
      return [...tools, ...(client === undefined ? [] : [webSearchTool(client)]), ...(await connectorTools(deps.connectors, signal))];
    },
    system: () => taskPrompt(now()),
    model,
    planConsent: deps.planConsent,
    onChange: tell,
  });
  const cost = (id: string): { usd: number | null; unknownCalls: number } => {
    const { usd, unknown } = deps.spent(id);
    return { usd, unknownCalls: unknown };
  };
  const view = { store, mode, cost, model, pausedBy: (id: string) => runner.pausedBy(id) };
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
        "tasks.answer": answerRoute({
          gate,
          row,
          allowTool: (connectorKey, tool) => {
            deps.connectors.allow(connectorKey, tool);
            return Promise.resolve();
          },
          onAnswered: (id) => runner.wake(id),
          plan: {
            answer: (id, request) => answerPlan({ store, model, save: deps.savePlanConsent }, id, request),
            changed: () => runner.planChanged(),
          },
          now,
        }),
        "tasks.stop": stopRoute(control),
        "tasks.continue": continueRoute(control),
        "tasks.message": messageRoute(control),
      },
      fallback: (_req, { pathKnown }) => (pathKnown ? Response.json({ error: "method_not_allowed" }, { status: 405 }) : refusal("not_found")),
    },
    conversationTurn: () => slot.conversationTurn(),
    settingsChanged: () => runner.planChanged(),
    start: () => runner.recover(),
    stop: () => runner.close(),
  };
}
