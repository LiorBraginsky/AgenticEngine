import type { SettingsView, TaskModel, TaskRow } from "@agentic/contracts";
import { modelRows, serviceMark, serviceOf } from "../settings/model-service.js";
import type { DropdownOption } from "../ui/index.js";

const MARK_SIZE = 18;

export type AiOption = DropdownOption & { lead: Element };

export interface TaskAis {
  refresh(): Promise<void>;
  learn(tasks: readonly TaskRow[]): Promise<boolean>;
  mark(model: TaskModel): Element;
  options(current: TaskModel, tasks: readonly TaskRow[]): AiOption[];
}

function stateOf(ref: string, talks: boolean, problem: string | undefined, tasks: readonly TaskRow[]): string | undefined {
  const working = tasks.filter((t) => t.status === "working" && t.model?.ref === ref).length;
  if (problem !== undefined) return problem;
  if (talks) return "Answers you";
  return working === 0 ? undefined : `${working} ${working === 1 ? "task" : "tasks"} now`;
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
      return [...own, ...mine.map(({ ref, name, service, inUse, problem }) => {
        const state = stateOf(ref, inUse, problem, tasks);
        return {
          value: ref, label: name, note: service.name, lead: serviceMark(service, MARK_SIZE), disabled: problem !== undefined && ref !== current.ref,
          ...(state === undefined ? {} : { aside: state }),
        };
      })];
    },
  };
}
