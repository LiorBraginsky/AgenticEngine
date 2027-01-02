import type { TaskRow } from "@agentic/contracts";
import { button, pressEnds, pressRow, pressWith } from "../ui/index.js";
import { background } from "../lifecycle/background.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h, refill, row, setting, yesNo } from "./dom.js";
import { answersNow, checkLocalModel, type AnswersNow, type LocalProblem, type TroubleOf } from "./answers-now.js";
import { connectedBy, modelRows, serviceMark, type ModelRow } from "./model-service.js";
import { allowTools, asksForTools, change, listing, mustStayOn, pausing, switchModel, type ListChange } from "./my-models.js";
import { createGetModels, type GetModels, type OfferPlace } from "./get-models.js";
import { nameOf } from "./index-of-settings.js";
import { stateText, workingOn } from "./model-state.js";
import { pressQueue } from "./press-queue.js";
import { ignoreSecondPress } from "./second-press.js";
import type { SettingsView } from "./types.js";
import { isFocusLost, isInNotice, press, shownOf, UNDO, undoing, undone, undoNotice, type Done, type Tell } from "./undo-notice.js";

export interface MyModelsDeps {
  api: SettingsApiDeps;
  onSaved(): void;
  onAnswer(now: AnswersNow): void;
  onMore(): void;
  tell: Tell;
  troubleOf?: TroubleOf;
  tasks?(): readonly TaskRow[];
  schedule?: (run: () => void) => () => void;
}

export interface MyModelsPanel {
  readonly offers: Pick<GetModels, "el">;
  more(place?: OfferPlace): void;
  leaveMore(): void;
  left(): void;
  refresh(): Promise<void>;
  redraw(): void;
}

export function mountMyModels(el: HTMLElement, deps: MyModelsDeps): MyModelsPanel {
  let view: SettingsView | undefined;
  let isAdding = false;
  let busy = false;
  const queue = pressQueue("settings/my-models");
  const secondPress = ignoreSecondPress(el);
  let seq = 0;
  let failed: string | undefined;
  let local: LocalProblem | undefined;
  let checks = 0;
  let shown = "";
  let done: Done | undefined;
  const tasks = (): readonly TaskRow[] => deps.tasks?.() ?? [];
  let isLeft = false;
  const notice = undoNotice(deps.tell);
  const undo = (d: Done): void => guard(UNDO, () => change(deps.api, undoing(d)).then((r) => {
    if (r.kind === "ok" && !isLeft) done = undone();
    return r;
  }), d.at)();
  const more = setting("get-models", h("div", {}, [button(nameOf("get-models"), { onClick: deps.onMore, attrs: { name: "get-models", "data-item": "get-models", "data-action": "get-models" } })]));
  const part = setting("my-models", h("div", { className: "mm-part" }));
  const screen = createGetModels({
    api: deps.api,
    view: () => view,
    onChange: (r) => {
      const earlier = failed;
      take(r);
      if (isAdding) failed = undefined;
      else failed ??= earlier;
      draw();
    },
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
  });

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

  async function run(task: () => Promise<ListChange>, isNext: boolean, back: string | undefined): Promise<void> {
    const from = focused() ?? (isInNotice(document.activeElement) ? UNDO : undefined);
    const earlier = isNext ? failed : undefined;
    busy = true;
    draw();
    secondPress.moved();
    try {
      take(await task());
      failed ??= earlier;
    } finally {
      busy = false;
      const lost = isFocusLost();
      draw();
      secondPress.moved();
      if (from !== undefined && (lost || document.activeElement === document.body)) focusOn(back ?? from);
    }
  }

  const guard = (key: string, task: () => Promise<ListChange>, back?: string) => (): void => {
    isLeft = false;
    queue.add(key, (isNext) => run(task, isNext, back));
  };

  function stateOf(v: SettingsView, m: ModelRow, now: AnswersNow): HTMLElement | null {
    if (m.problem !== undefined) return h("span", { className: "mm-problem", text: m.problem });
    if (m.inUse && !now.ok) return h("span", { className: "mm-problem", text: "Can't answer now" });
    const text = stateText(v, m, tasks());
    return text === "" ? null : h("span", { className: "mm-now", text });
  }

  function links(v: SettingsView, m: ModelRow): HTMLElement[] {
    const rests = m.paused === true;
    const link = (text: string, key: string, onClick: () => void): HTMLElement =>
      button(text, { kind: "link", tone: text === "Remove" ? "danger" : "quiet", className: "link", onClick, attrs: { "aria-label": `${text} ${m.name}`, "data-action": text.toLowerCase(), "data-focus": `${key} ${m.ref}`, name: `${key} ${m.ref}` } });
    const act = (key: string, edit: Parameters<typeof press>[1], said: string): (() => void) => guard(`${key} ${m.ref}`, () => press(deps.api, edit, said, (d) => { done = d === undefined || isLeft ? undefined : { ...d, at: `${key} ${m.ref}` }; }));
    return [
      ...(rests || !mustStayOn(v, m.ref) ? [link(rests ? "Resume" : "Pause", "pause", act("pause", pausing(m, !rests), rests ? `${m.name} works again.` : `${m.name} is paused.`))] : []),
      ...(m.inUse || workingOn(tasks(), m.ref) > 0 ? [] : [link("Remove", "remove", act("remove", listing(m, false), `${m.name} is off your list.`))]),
    ];
  }

  function modelRow(v: SettingsView, m: ModelRow, now: AnswersNow, tabbable: boolean): HTMLElement {
    const pick = pressRow({
      title: h("span", { className: "ml-name", text: m.name }),
      sub: h("span", { className: "ml-facts", text: m.problem === undefined ? connectedBy(v, m.ref) : m.service.name }),
      mark: true,
      lead: serviceMark(m.service, 18),
      aside: stateOf(v, m, now),
      look: "bare",
      wraps: true,
      className: "ml-row",
      attrs: { role: "radio", "aria-checked": String(m.inUse), "data-model": m.ref, "data-item": m.ref, "data-focus": `use ${m.ref}` },
    });
    pick.tabIndex = tabbable ? 0 : -1;
    if ((m.problem !== undefined || m.paused === true) && !m.inUse) pick.setAttribute("aria-disabled", "true");
    else if (!m.inUse) pick.addEventListener("click", guard(`use ${m.ref}`, () => switchModel(deps.api, m.ref)));
    return pressWith(pick, [pressEnds(links(v, m))], "mm-row");
  }

  function list(v: SettingsView, rows: readonly ModelRow[], now: AnswersNow): HTMLElement {
    const at = Math.max(0, rows.findIndex((r) => r.inUse));
    const box = h("div", { className: "ml-list mm-list", attrs: { role: "radiogroup", "aria-label": "Which model answers you", "aria-busy": String(busy) } }, rows.map((r, i) => modelRow(v, r, now, i === at)));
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
    box.addEventListener("change", guard("tools", () => allowTools(deps.api, now.ref, box.checked)));
    return [
      row("model-tools", box, undefined, `${now.name} can use Engine's tools`),
      ...(ask.on ? [h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING })] : []),
    ];
  }

  function focusOn(key: string): void {
    ([...el.querySelectorAll<HTMLElement>("[data-focus]")].find((n) => n.dataset["focus"] === key) ?? part.querySelector<HTMLElement>('[aria-checked="true"]') ?? more.querySelector("button"))?.focus({ preventScroll: true });
  }

  function draw(): void {
    if (view === undefined) return;
    const v = view;
    const now = answersNow(v, local, deps.troubleOf);
    deps.onAnswer(now);
    const rows = modelRows(v);
    if (!busy) notice(shownOf(v, done, undo));
    const next = JSON.stringify([rows.map((r) => [r, connectedBy(v, r.ref), stateText(v, r, tasks()), mustStayOn(v, r.ref)]), now.ok, asksForTools(v), busy, failed]);
    if (next === shown) return;
    shown = next;
    const focus = focused();
    refill(part, [rows.length === 0 ? h("p", { className: "hint", attrs: { "data-note": "none" }, text: "No model yet. Get one, or connect a service first." }) : list(v, rows, now), note(), ...toolsRow(v, rows.find((r) => r.inUse))].filter((n) => n !== null));
    if (focus !== undefined) focusOn(focus);
  }

  el.replaceChildren(part, more);

  return {
    offers: screen,
    more(place) {
      isAdding = true;
      background(screen.open(place), "settings/my-models");
    },
    leaveMore() {
      isAdding = false;
      screen.leave();
    },
    left() {
      isLeft = true;
      done = undefined;
      draw();
    },
    async refresh() {
      const mine = ++seq;
      const r = await loadSettings(deps.api);
      if (mine !== seq || busy || r.kind !== "ok") return;
      const isFirst = view === undefined;
      look(r.view);
      draw();
      if (isFirst && isAdding) await screen.open();
    },
    redraw: draw,
  };
}
