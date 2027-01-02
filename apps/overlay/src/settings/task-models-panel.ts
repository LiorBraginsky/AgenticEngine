import type { TaskRow } from "@agentic/contracts";
import { button } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { h, heading, refill, setting } from "./dom.js";
import { createGetModels, type GetModels } from "./get-models.js";
import { nameOf } from "./index-of-settings.js";
import { brandOf, modelRows, serviceMark, serviceOf, type ModelRow } from "./model-service.js";
import { doTasks, isWorking, stateText } from "./model-state.js";
import { change, forTasks, mustStayOn, pausing, type Edit, type ListChange } from "./my-models.js";
import { pressQueue } from "./press-queue.js";
import { ignoreSecondPress } from "./second-press.js";
import type { SettingsView } from "./types.js";
import { isFocusLost, isInNotice, press, shownOf, UNDO, undoing, undone, undoNotice, type Done, type Tell } from "./undo-notice.js";

const MARK = 20;

export interface TaskModelsDeps {
  api: SettingsApiDeps;
  tasks(): readonly TaskRow[];
  thinkSame?(): readonly string[];
  onSaved(): void;
  onAdd(): void;
  tell: Tell;
  schedule?: (run: () => void) => () => void;
}

export interface TaskModelsPanel {
  readonly page: HTMLElement;
  readonly add: HTMLElement;
  readonly offers: Pick<GetModels, "open" | "leave">;
  show(view: SettingsView): void;
  redraw(): void;
  left(): void;
}

export function mountTaskModels({ api, tasks, thinkSame, onSaved, onAdd, tell, schedule }: TaskModelsDeps): TaskModelsPanel {
  let view: SettingsView | undefined;
  let busy = false;
  const queue = pressQueue("settings/task-models");
  let failed: string | undefined;
  let done: Done | undefined;
  let shown = "";
  const lead = h("p", { className: "st-lead" });
  const addLink = setting("add-task-model", button("Add a model", { kind: "link", className: "link", onClick: onAdd, attrs: { name: "add-task-model", "aria-label": nameOf("add-task-model"), "data-action": "add-task-model" } }));
  const list = h("div", { className: "card-body" });
  const working = h("div", { className: "card-body" });
  const workingCard = h("section", { className: "card" }, [heading("Working now"), working]);
  const yours = h("div", { className: "card-body" });
  const yoursCard = h("section", { className: "card" }, [heading("Yours"), yours]);
  const more = h("section", { className: "card" }, [heading("Get more")]);
  const problems = [0, 1].map(() => h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" } }));
  let isLeft = false;
  const notice = undoNotice(tell);
  const offers = createGetModels({
    api, isForTasks: true, view: () => view,
    onChange: (r) => { take(r); draw(); },
    ...(schedule ? { schedule } : {}),
  });
  const page = h("div", { className: "st-page" }, [lead, setting("task-models", h("section", { className: "card" }, [heading(nameOf("task-models"), addLink), list, problems[0] ?? null])), workingCard]);
  const add = setting("task-offers", h("div", { className: "st-page" }, [h("div", {}, [yoursCard, problems[1] ?? null]), more]));

  const secondPress = [page, add].map(ignoreSecondPress);

  function redrawn(): void {
    draw();
    secondPress.forEach((p) => p.moved());
  }

  function take(r: ListChange): void {
    failed = r.kind === "failed" ? `Not saved. ${r.text}` : undefined;
    if (r.kind !== "ok") return;
    view = r.view;
    onSaved();
  }

  function focusOn(at: HTMLElement, names: readonly string[]): void {
    const all = [...at.querySelectorAll<HTMLElement>("button[name]")];
    (names.map((name) => all.find((n) => n.getAttribute("name") === name)).find((n) => n !== undefined) ?? all[0])?.focus({ preventScroll: true });
  }

  const run = (key: string, edit: Edit, said?: string, back?: string): void => {
    isLeft = false;
    queue.add(key, async (isNext) => {
    const active = document.activeElement;
    const at = [page, add].find((p) => p.contains(active)) ?? (isInNotice(active) && back !== undefined ? (back.startsWith("add ") ? add : page) : undefined);
    const from = active?.getAttribute("name") ?? "";
    const earlier = isNext ? failed : undefined;
    busy = true;
    redrawn();
    try {
      const r = await (said === undefined ? change(api, edit) : press(api, edit, said, (d) => { done = d === undefined || isLeft ? undefined : { ...d, at: key }; }));
      take(r);
      if (said === undefined && r.kind === "ok" && !isLeft) done = undone();
      failed ??= earlier;
    } finally {
      busy = false;
      const isLost = isFocusLost();
      redrawn();
      if (at !== undefined && (isLost || isFocusLost())) focusOn(at, [from, ...(back === undefined ? [] : [back])]);
    }
    });
  };

  const modelField = (m: ModelRow, state: string, controls: HTMLElement[]): HTMLElement =>
    h("div", { className: `field tm-row${m.paused === true ? " is-paused" : ""}`, attrs: { "data-model": m.ref, "data-item": m.ref } }, [
      h("span", { className: "ml-logo" }, [serviceMark(m.service, MARK)]),
      h("span", { className: "field-text" }, [h("span", { className: "field-label", text: m.name }), h("span", { className: "hint", text: thinkSame?.().includes(m.ref) === true ? "Always thinks the same" : brandOf(m.service.name) })]),
      m.problem !== undefined ? h("span", { className: "mm-problem", text: m.problem }) : state === "" ? null : h("span", { className: "mm-now", text: state }),
      ...controls,
    ]);

  const link = (text: string, m: ModelRow, edit: Edit, said: string): HTMLElement => {
    const name = `${text === "Remove" ? "remove" : "pause"} ${m.ref}`;
    return button(text, { kind: "link", tone: text === "Remove" ? "danger" : "quiet", className: "link", onClick: () => run(name, edit, said), attrs: { "aria-label": `${text} ${m.name}`, "data-action": text.toLowerCase(), name } });
  };

  function allowed(v: SettingsView, m: ModelRow): HTMLElement {
    const rests = m.paused === true;
    return modelField(m, stateText(v, m, tasks()), [
      ...(rests ? [link("Resume", m, pausing(m, false), `${m.name} works again.`)] : mustStayOn(v, m.ref) ? [] : [link("Pause", m, pausing(m, true), `${m.name} is paused.`)]),
      link("Remove", m, forTasks(m, false), `${m.name} does no tasks now.`),
    ]);
  }

  const taskField = (v: SettingsView, { id, title, model }: TaskRow): HTMLElement => h("div", { className: "field tm-row", attrs: { "data-task": id } }, [
    h("span", { className: "ml-logo" }, model === undefined ? [] : [serviceMark(serviceOf(v, model.ref), MARK)]),
    h("span", { className: "field-text" }, [h("span", { className: "field-label", text: title }), model === undefined ? null : h("span", { className: "hint", text: [model.name, model.service].filter((t) => t !== null).join(", ") })]),
  ]);

  const empty = (text: string): HTMLElement => h("p", { className: "hint", attrs: { "data-note": "none" }, text });

  function draw(): void {
    if (view === undefined) return;
    const v = view;
    if (!busy) notice(shownOf(v, done, (d) => run(UNDO, undoing(d), undefined, d.at)));
    for (const p of problems) {
      p.hidden = failed === undefined;
      if (p.textContent !== (failed ?? "")) p.textContent = failed ?? "";
    }
    const rows = modelRows(v);
    const now = tasks().filter(isWorking);
    const next = JSON.stringify([rows, now, v.settings.models, thinkSame?.()]);
    if (next === shown) return;
    shown = next;
    const mine = rows.filter((m) => m.tasks !== false);
    const others = rows.filter((m) => m.tasks === false);
    const able = doTasks(v);
    const example = able.find((m) => !m.inUse) ?? able[0];
    lead.textContent = `Engine picks from these models for each task.${example === undefined ? "" : ` Or name one: “Compare the flights with ${example.name}.”`}`;
    const why = mine.length === 0 ? "Add a model, so that Engine can do tasks." : able.length === 0 ? "None of these can work now, so Engine can't do tasks." : undefined;
    refill(list, [...mine.map((m) => allowed(v, m)), ...(why === undefined ? [] : [empty(why)])]);
    workingCard.hidden = now.length === 0;
    refill(working, now.map((t) => taskField(v, t)));
    yoursCard.hidden = others.length === 0;
    refill(yours, others.map((m) => modelField(m, stateText(v, m, tasks()), [button("Add", { onClick: () => run(`add ${m.ref}`, forTasks(m, true), m.paused === true ? `${m.name} is added, but it is paused. It does no tasks until you resume it.` : `${m.name} can do tasks now.`), attrs: { "aria-label": `Add ${m.name}`, "data-action": "add", name: `add ${m.ref}` } })])));
  }

  return {
    page, add,
    offers: {
      open(place) {
        more.append(offers.el);
        return offers.open(place);
      },
      leave() {
        offers.leave();
        offers.el.remove();
      },
    },
    show(next) {
      if (!busy) view = next;
      draw();
    },
    redraw: draw,
    left() {
      isLeft = true;
      done = undefined;
      failed = undefined;
      draw();
    },
  };
}
