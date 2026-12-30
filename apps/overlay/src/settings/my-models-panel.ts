import type { SpeechState } from "@agentic/contracts";
import { button, controlOf, hasOpenList, pressRow } from "../ui/index.js";
import { background } from "../lifecycle/background.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h, heading, row, select, setting, yesNo } from "./dom.js";
import { answersNow, checkLocalModel, type AnswersNow, type LocalProblem } from "./answers-now.js";
import { connectedBy, modelRows, serviceMark, type ModelRow } from "./model-service.js";
import { allowTools, asksForTools, chooseMemoryModel, listModel, modelName, switchModel, type ListChange } from "./my-models.js";
import { createAddScreen, type AddScreen } from "./my-models-add.js";
import { nameOf } from "./index-of-settings.js";
import type { SettingsView } from "./types.js";

export interface MyModelsDeps {
  api: SettingsApiDeps;
  onSaved(): void;
  memory: HTMLElement;
  onAnswer(now: AnswersNow, speech?: SpeechState): void;
}

export interface MyModelsPanel {
  refresh(): Promise<void>;
  recheck(): Promise<void>;
  empty(): boolean;
}

export function mountMyModels(el: HTMLElement, deps: MyModelsDeps): MyModelsPanel {
  let view: SettingsView | undefined;
  let adding: AddScreen | undefined;
  let busy = false;
  let seq = 0;
  let failed: { text: string; memory: boolean } | undefined;
  let local: LocalProblem | undefined;
  let checks = 0;

  function look(next: SettingsView): void {
    view = next;
    const mine = ++checks;
    background(checkLocalModel(deps.api, next).then((found) => {
      if (mine !== checks || JSON.stringify(found) === JSON.stringify(local)) return;
      local = found;
      draw();
    }), "settings/my-models");
  }

  function take(r: ListChange, memory = false): void {
    seq++;
    failed = r.kind === "failed" ? { text: r.text, memory } : undefined;
    if (r.kind !== "ok") return;
    look(r.view);
    deps.onSaved();
  }

  const parts = [el, deps.memory];
  const note = (memory: boolean): HTMLElement | null => (failed?.memory === memory ? h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" }, text: failed.text }) : null);

  const focused = (): string | undefined => {
    const active = controlOf(document.activeElement);
    return active instanceof HTMLElement && parts.some((p) => p.contains(active)) ? active.dataset["focus"] : undefined;
  };

  function run(task: Promise<ListChange>, memory: boolean): void {
    const from = focused();
    busy = true;
    draw();
    background(task.then((r) => take(r, memory)).finally(() => {
      busy = false;
      const lost = document.activeElement === document.body || document.activeElement === null;
      draw();
      if (from !== undefined && lost) focusOn(from);
    }), "settings/my-models");
  }

  const guard = (task: () => Promise<ListChange>, memory = false) => (): void => {
    if (!busy) run(task(), memory);
  };

  function stateOf(m: ModelRow, now: AnswersNow): HTMLElement | null {
    if (m.problem !== undefined) return h("span", { className: "mm-problem", text: m.problem });
    if (!m.inUse) return null;
    return now.ok ? h("span", { className: "mm-now", text: "Answers you" }) : h("span", { className: "mm-problem", text: "Can't answer now" });
  }

  function modelRow(v: SettingsView, m: ModelRow, now: AnswersNow, tabbable: boolean): HTMLElement {
    const pick = pressRow({
      title: h("span", { className: "ml-name", text: m.name }),
      sub: h("span", { className: "ml-facts", text: m.problem === undefined ? connectedBy(v, m.ref) : m.service.name }),
      mark: true,
      lead: serviceMark(m.service, 18),
      aside: stateOf(m, now),
      look: "bare",
      className: "ml-row",
      attrs: { role: "radio", "aria-checked": String(m.inUse), "data-model": m.ref, "data-focus": `use ${m.ref}` },
    });
    pick.tabIndex = tabbable ? 0 : -1;
    if (m.problem !== undefined && !m.inUse) pick.setAttribute("aria-disabled", "true");
    else if (!m.inUse) pick.addEventListener("click", guard(() => switchModel(deps.api, m.ref)));
    const drop = button("Remove", { kind: "link", tone: "quiet", className: "link", onClick: guard(() => listModel(deps.api, m, false)), attrs: { "aria-label": `Remove ${m.name}`, "data-action": "remove", "data-focus": `remove ${m.ref}` } });
    return h("div", { className: "mm-row" }, [pick, m.inUse ? null : drop]);
  }

  function list(v: SettingsView, rows: readonly ModelRow[], now: AnswersNow): HTMLElement {
    const at = Math.max(0, rows.findIndex((r) => r.inUse));
    const box = h("div", { className: "ml-list mm-list", attrs: { role: "radiogroup", "aria-label": "My models", "aria-busy": String(busy) } }, rows.map((r, i) => modelRow(v, r, now, i === at)));
    box.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
      const all = [...box.querySelectorAll<HTMLButtonElement>(".ml-row")];
      const from = all.findIndex((r) => r === document.activeElement);
      if (step === 0 || from < 0) return;
      e.preventDefault();
      all[(from + step + all.length) % all.length]?.focus();
    });
    return box;
  }

  function toolsRow(v: SettingsView, now: ModelRow | undefined): Node[] {
    const ask = asksForTools(v);
    if (ask === undefined || now === undefined) return [];
    const box = yesNo("my-model-tools", ask.on);
    box.dataset["focus"] = "tools";
    box.disabled = busy;
    box.addEventListener("change", guard(() => allowTools(deps.api, now.ref, box.checked)));
    return [
      row("model-tools", box, undefined, `${now.name} can use Engine's tools`),
      ...(ask.on ? [h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING })] : []),
    ];
  }

  function memoryCard(v: SettingsView, rows: readonly ModelRow[]): HTMLElement {
    const now = v.settings.models.memory;
    const extra = now !== null && !rows.some((r) => r.ref === now) ? [{ value: now, label: modelName(v, now) }] : [];
    const options = rows.map((r) => ({ value: r.ref, label: `${r.name} · ${r.service.name}`, disabled: r.problem !== undefined && r.ref !== now }));
    const pick = select({
      label: nameOf("memory-model"),
      name: "my-memory-model",
      options: [{ value: "", label: "Same as talking" }, ...options, ...extra],
      value: now ?? "",
      disabled: busy,
      onChange: (ref) => guard(() => chooseMemoryModel(deps.api, ref === "" ? null : ref), true)(),
    });
    controlOf(pick)?.setAttribute("data-focus", "memory");
    return h("div", { className: "mm-part" }, [heading("Memory"), row("memory-model", pick, "Writes down what to remember, if you turned that on."), note(true)]);
  }

  function openAdd(): void {
    if (view === undefined) return;
    const start = view;
    const screen = createAddScreen({
      api: deps.api,
      view: () => view ?? start,
      onChange: (r) => {
        const earlier = failed;
        take(r);
        if (adding === screen) failed = undefined;
        else failed ??= earlier;
        draw();
      },
      onClose: () => {
        adding = undefined;
        draw();
        el.querySelector<HTMLElement>('[data-action="add"]')?.focus();
      },
    });
    adding = screen;
    draw();
    background(screen.load(), "settings/my-models");
    screen.el.querySelector<HTMLElement>("button")?.focus();
  }

  function focusOn(key: string): void {
    (parts.flatMap((p) => [...p.querySelectorAll<HTMLElement>("[data-focus]")]).find((n) => n.dataset["focus"] === key) ?? el.querySelector<HTMLElement>('[data-action="add"]'))?.focus();
  }

  function draw(): void {
    if (view === undefined) return;
    const v = view;
    const now = answersNow(v, local);
    deps.onAnswer(now, v.status.speech);
    deps.memory.hidden = adding !== undefined;
    if (adding !== undefined) {
      if (el.firstChild !== adding.el) el.replaceChildren(adding.el);
      return;
    }
    const focus = focused();
    const rows = modelRows(v);
    el.hidden = rows.length === 0;
    deps.memory.replaceChildren(...(rows.length > 0 ? [memoryCard(v, rows)] : []));
    if (rows.length === 0) return el.replaceChildren();
    el.replaceChildren(setting("my-models", h("div", { className: "mm-part" }, [
      heading(nameOf("my-models"), button("Add a model", { kind: "link", className: "link", onClick: openAdd, attrs: { "data-action": "add" } })),
      list(v, rows, now),
      note(false),
      ...toolsRow(v, rows.find((r) => r.inUse)),
    ])));
    if (focus !== undefined) focusOn(focus);
  }

  async function reload(onlyChanged: boolean): Promise<void> {
    const mine = ++seq;
    const r = await loadSettings(deps.api);
    if (mine !== seq || busy || r.kind !== "ok") return;
    const same = JSON.stringify(view) === JSON.stringify(r.view);
    if (same && onlyChanged) return;
    look(r.view);
    if (!same || !hasOpenList(deps.memory)) draw();
  }

  return {
    refresh: () => reload(false),
    recheck: () => reload(true),
    empty: () => view !== undefined && modelRows(view).length === 0,
  };
}
