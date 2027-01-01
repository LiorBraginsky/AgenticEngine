import { background } from "../lifecycle/background.js";
import { loadSettings, type SettingsApiDeps } from "../settings/api.js";
import { modelRows, serviceIcon, type ModelRow } from "../settings/model-service.js";
import { switchModel, switchNote } from "../settings/my-models.js";
import type { SettingsView } from "../settings/types.js";
import { controlOf, dropdown, type DropdownOption } from "../ui/index.js";

export interface ModelSwitchDeps {
  api: SettingsApiDeps;
  palette: { readonly input: HTMLInputElement; readonly statusSlot: HTMLElement };
  write<T>(task: () => Promise<T>): Promise<T>;
  openSettings(): void;
}

export interface ModelSwitch {
  open(): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
}

function optionOf({ ref, name, service, inUse, problem: lack, paused }: ModelRow): DropdownOption {
  const problem = lack ?? (paused === true ? "Paused" : undefined);
  const state = inUse ? "In use" : problem;
  return {
    value: ref, label: name, note: service.name, lead: serviceIcon(service, 18), disabled: problem !== undefined && !inUse,
    ...(state === undefined ? {} : { aside: state }),
  };
}

export function mountModelSwitch(deps: ModelSwitchDeps): ModelSwitch {
  const { input, statusSlot } = deps.palette;
  let rows: ModelRow[] = [];
  let writing = false;
  let seq = 0;

  const list = dropdown<string>({
    label: "Model",
    name: "model",
    value: "",
    groups: [],
    look: "chip",
    placeholder: "Pick a model",
    foot: "The conversation goes on, and the new model sees it.",
    returnTo: input,
    action: { label: "Add or remove models…", onSelect: () => deps.openSettings() },
    save(ref) {
      const work = use(ref);
      background(work, "palette/model-switch");
      return work;
    },
  });
  list.el.classList.add("pl-model");
  list.el.hidden = true;
  statusSlot.after(list.el);

  function take(view: SettingsView): void {
    rows = modelRows(view);
    const now = rows.find((r) => r.inUse);
    list.el.hidden = rows.length === 0;
    list.update([{ options: rows.map(optionOf) }], now?.ref ?? "", switchNote(view));
    controlOf(list.el)?.setAttribute("title", now !== undefined ? `${now.name} · ${now.service.name}. Click to switch.` : "Pick a model");
  }

  async function use(ref: string): Promise<string | undefined> {
    writing = true;
    try {
      const r = await deps.write(() => switchModel(deps.api, ref));
      seq++;
      if (r.kind === "failed") return r.text;
      take(r.view);
      return switchNote(r.view);
    } finally {
      writing = false;
    }
  }

  async function refresh(): Promise<void> {
    const mine = ++seq;
    const r = await loadSettings(deps.api);
    if (mine === seq && !writing && r.kind === "ok") take(r.view);
  }

  window.addEventListener("focus", () => background(refresh(), "palette/model-switch"));
  background(refresh(), "palette/model-switch");

  return {
    refresh,
    close: () => list.close(),
    async open() {
      await refresh();
      input.value = "";
      input.dispatchEvent(new window.Event("input"));
      if (rows.length === 0) deps.openSettings();
      else list.open();
    },
  };
}
