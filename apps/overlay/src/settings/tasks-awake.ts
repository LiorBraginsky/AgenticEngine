import { background } from "../lifecycle/background.js";
import { toggle } from "../ui/ds.js";
import { loadSettings, updateSettings, type SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import type { SettingsView } from "./types.js";

const ABOUT = "While a task is working. Only when the Mac is plugged in.";
const NOT_SAVED = "Not saved. Try again.";

export interface TasksAwakeRow {
  readonly element: HTMLElement;
  refresh(): Promise<void>;
}

const keptAwake = (view: SettingsView): boolean => view.settings.tasks?.keepAwake === true;

export function createTasksAwake(api: SettingsApiDeps): TasksAwakeRow {
  let shown = false;
  let wanted: boolean | undefined;
  let saving = false;
  let latest = 0;

  const input = toggle({ checked: false, onChange: (on) => background(choose(on), "settings/tasks-awake") });
  input.id = "tasks-awake";
  input.setAttribute("aria-describedby", "tasks-awake-about");
  const said = h("p", { className: "hint tasks-said", attrs: { role: "status" } });
  const element = h("div", {}, [
    h("label", { className: "field" }, [
      h("span", { className: "field-label", text: "Keep this Mac awake" }),
      input,
      h("span", { className: "hint", text: ABOUT, attrs: { id: "tasks-awake-about" } }),
    ]),
    said,
  ]);

  function show(on: boolean): void {
    shown = on;
    input.checked = on;
  }

  async function load(): Promise<boolean> {
    const mine = ++latest;
    const loaded = await loadSettings(api);
    if (mine !== latest || loaded.kind !== "ok") return false;
    show(keptAwake(loaded.view));
    return true;
  }

  async function save(on: boolean): Promise<boolean> {
    const saved = await updateSettings(api, ({ settings }) => ({ ...settings, tasks: { mode: "manual", ...settings.tasks, keepAwake: on } }));
    latest += 1;
    if (saved.kind !== "ok") return false;
    shown = keptAwake(saved.view);
    return true;
  }

  async function choose(on: boolean): Promise<void> {
    wanted = on;
    if (saving) return;
    saving = true;
    said.textContent = "";
    while (wanted !== undefined) {
      const next: boolean = wanted;
      wanted = undefined;
      latest += 1;
      const known = (await save(next)) || (await load());
      if (wanted !== undefined) continue;
      show(shown);
      said.textContent = known && shown === next ? "" : NOT_SAVED;
    }
    saving = false;
  }

  return {
    element,
    async refresh() {
      if (saving) return;
      const before = shown;
      if ((await load()) && shown !== before) said.textContent = "";
    },
  };
}
