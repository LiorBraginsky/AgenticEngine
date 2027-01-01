import { button, pressRow } from "../ui/index.js";
import { background } from "../lifecycle/background.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h, heading, refill, row, setting, yesNo } from "./dom.js";
import { answersNow, checkLocalModel, type AnswersNow, type LocalProblem, type TroubleOf } from "./answers-now.js";
import { connectedBy, modelRows, serviceMark, type ModelRow } from "./model-service.js";
import { allowTools, asksForTools, listModel, switchModel, type ListChange } from "./my-models.js";
import { createAddScreen, type AddScreen } from "./my-models-add.js";
import { nameOf } from "./index-of-settings.js";
import type { SettingsView } from "./types.js";

export interface MyModelsDeps {
  api: SettingsApiDeps;
  onSaved(): void;
  onAnswer(now: AnswersNow): void;
  troubleOf?: TroubleOf;
}

export interface MyModelsPanel {
  refresh(): Promise<void>;
  redraw(): void;
}

export function mountMyModels(el: HTMLElement, deps: MyModelsDeps): MyModelsPanel {
  let view: SettingsView | undefined;
  let adding: AddScreen | undefined;
  let busy = false;
  let seq = 0;
  let failed: string | undefined;
  let local: LocalProblem | undefined;
  let checks = 0;
  let shown = "";
  const head = heading(nameOf("my-models"), button("Add a model", { kind: "link", className: "link", onClick: openAdd, attrs: { "data-action": "add" } }));
  const part = setting("my-models", h("div", { className: "mm-part" }));

  function look(next: SettingsView): void {
    view = next;
    const mine = ++checks;
    background(checkLocalModel(deps.api, next).then((found) => {
      if (mine !== checks || JSON.stringify(found) === JSON.stringify(local)) return;
      local = found;
      draw();
    }), "settings/my-models");
  }

  function take(r: ListChange): void {
    seq++;
    failed = r.kind === "failed" ? r.text : undefined;
    if (r.kind !== "ok") return;
    look(r.view);
    deps.onSaved();
  }

  const note = (): HTMLElement | null => (failed === undefined ? null : h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" }, text: failed }));

  const focused = (): string | undefined => {
    const active = document.activeElement;
    return active instanceof HTMLElement && el.contains(active) ? active.dataset["focus"] : undefined;
  };

  function run(task: Promise<ListChange>): void {
    const from = focused();
    busy = true;
    draw();
    background(task.then((r) => take(r)).finally(() => {
      busy = false;
      const lost = document.activeElement === document.body || document.activeElement === null;
      draw();
      if (from !== undefined && lost) focusOn(from);
    }), "settings/my-models");
  }

  const guard = (task: () => Promise<ListChange>) => (): void => {
    if (!busy) run(task());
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
    ([...el.querySelectorAll<HTMLElement>("[data-focus]")].find((n) => n.dataset["focus"] === key) ?? el.querySelector<HTMLElement>('[data-action="add"]'))?.focus({ preventScroll: true });
  }

  function draw(): void {
    if (view === undefined) return;
    const v = view;
    const now = answersNow(v, local, deps.troubleOf);
    deps.onAnswer(now);
    if (adding !== undefined) {
      if (el.firstChild !== adding.el) el.replaceChildren(adding.el);
      return;
    }
    const rows = modelRows(v);
    el.hidden = rows.length === 0;
    if (rows.length === 0) return el.replaceChildren();
    if (el.firstChild !== part) el.replaceChildren(part);
    const next = JSON.stringify([rows.map((r) => [r, connectedBy(v, r.ref)]), now.ok, asksForTools(v), busy, failed]);
    if (next === shown) return;
    shown = next;
    const focus = focused();
    refill(part, [head, list(v, rows, now), note(), ...toolsRow(v, rows.find((r) => r.inUse))].filter((n) => n !== null));
    if (focus !== undefined) focusOn(focus);
  }

  return {
    async refresh() {
      const mine = ++seq;
      const r = await loadSettings(deps.api);
      if (mine !== seq || busy || r.kind !== "ok") return;
      look(r.view);
      draw();
    },
    redraw: draw,
  };
}
