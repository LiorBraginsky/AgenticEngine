import { whyNoTasks, type NoTasks, type SettingsView, type TaskModel, type TaskRow } from "@agentic/contracts";
import { modelRows, serviceMark, serviceOf, type ModelRow } from "../settings/model-service.js";
import { workText } from "../settings/model-state.js";
import type { DropdownOption } from "../ui/index.js";

const MARK_SIZE = 18;
const RESTS: Readonly<Record<NoTasks, string>> = { paused: "The model of this task is paused. Resume it in Settings, Models.", off: "The model of this task is off for tasks. Add it in Settings, Models, Tasks." };

export type AiOption = DropdownOption & { lead: Element };

export interface TaskAis {
  refresh(): Promise<void>;
  learn(tasks: readonly TaskRow[]): Promise<boolean>;
  mark(model: TaskModel): Element;
  whyNone(ref: string): NoTasks | undefined;
  options(current: TaskModel, tasks: readonly TaskRow[]): AiOption[];
}

function stateOf({ ref, inUse, problem, ...marks }: ModelRow, tasks: readonly TaskRow[]): string | undefined {
  if (problem !== undefined) return problem;
  const why = whyNoTasks(marks);
  if (why !== undefined) return why === "paused" ? "Paused" : "Off for tasks";
  return inUse ? "Answers you" : workText(tasks, ref);
}

export async function restsText(ais: Pick<TaskAis, "refresh" | "whyNone">, { model }: TaskRow, said: string): Promise<string | undefined> {
  if (model === undefined) return undefined;
  await ais.refresh();
  const why = ais.whyNone(model.ref);
  return why === undefined ? undefined : `${said} ${RESTS[why]}`;
}

export function taskAis(load: () => Promise<SettingsView | undefined>): TaskAis {
  let view: SettingsView | undefined;
  const known = new Set<string>();
  let seq = 0;

  async function refresh(): Promise<void> {
    const mine = ++seq;
    const loaded = await load();
    if (mine === seq) view = loaded ?? view;
  }

  function mark({ ref, name, local }: TaskModel): Element {
    const { logo } = view === undefined ? {} : serviceOf(view, ref);
    return serviceMark({ name, ...(logo === undefined ? {} : { logo }), ...(local ? { local: true } : {}) }, MARK_SIZE);
  }

  return {
    refresh,
    mark,
    whyNone: (ref) => whyNoTasks(view?.settings.myModels?.find((m) => m.ref === ref)),
    async learn(tasks) {
      const fresh = tasks.flatMap(({ model }) => (model === undefined || known.has(model.ref) ? [] : [model.ref]));
      if (fresh.length === 0) return false;
      for (const ref of fresh) known.add(ref);
      const before = view;
      await refresh();
      if (view === before) for (const ref of fresh) known.delete(ref);
      return view !== before;
    },
    options(current, tasks) {
      const mine = view === undefined ? [] : modelRows(view);
      const own = mine.some((m) => m.ref === current.ref) ? [] : [{ value: current.ref, label: current.name, lead: mark(current), ...(current.service === null ? {} : { note: current.service }) }];
      return [...own, ...mine.map((m) => {
        const { ref, name, service, problem } = m;
        const state = stateOf(m, tasks);
        return {
          value: ref, label: name, note: service.name, lead: serviceMark(service, MARK_SIZE), disabled: (problem ?? whyNoTasks(m)) !== undefined && ref !== current.ref,
          ...(state === undefined ? {} : { aside: state }),
        };
      })];
    },
  };
}
