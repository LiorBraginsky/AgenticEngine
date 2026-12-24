import { background } from "../lifecycle/background.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { TOOLS_WARNING } from "./custom-server.js";
import { h, select } from "./dom.js";
import { connectedServices, modelRows, serviceMark, type ModelRow } from "./model-service.js";
import { allowTools, asksForTools, chooseMemoryModel, listModel, modelName, switchModel, switchNote, type ListChange } from "./my-models.js";
import { createAddScreen, type AddScreen } from "./my-models-add.js";
import type { SettingsView } from "./types.js";

export interface MyModelsDeps {
  api: SettingsApiDeps;
  onSaved(): void;
  onConnect(): void;
}

export interface MyModelsPanel {
  refresh(): Promise<void>;
  empty(): boolean;
}

export function mountMyModels(el: HTMLElement, deps: MyModelsDeps): MyModelsPanel {
  let view: SettingsView | undefined;
  let adding: AddScreen | undefined;
  let busy = false;
  let seq = 0;
  let failed: string | undefined;

  function take(r: ListChange): void {
    seq++;
    failed = r.kind === "failed" ? r.text : undefined;
    if (r.kind !== "ok") return;
    view = r.view;
    deps.onSaved();
  }

  const focused = (): string | undefined => {
    const active = document.activeElement;
    return active instanceof HTMLElement && el.contains(active) ? active.dataset["focus"] : undefined;
  };

  function run(task: Promise<ListChange>): void {
    const from = focused();
    busy = true;
    draw();
    background(task.then(take).finally(() => {
      busy = false;
      const lost = document.activeElement === document.body || document.activeElement === null;
      draw();
      if (from !== undefined && lost) focusOn(from);
    }), "settings/my-models");
  }

  const guard = (task: () => Promise<ListChange>) => (): void => {
    if (!busy) run(task());
  };

  function link(text: string, action: string, onClick: () => void): HTMLElement {
    const b = h("button", { className: "link", text, attrs: { type: "button", "data-action": action } });
    b.addEventListener("click", onClick);
    return b;
  }

  function modelRow(m: ModelRow, tabbable: boolean): HTMLElement {
    const pick = h("button", { className: "ml-row", attrs: { type: "button", role: "radio", "aria-checked": String(m.inUse), "data-model": m.ref, "data-focus": `use ${m.ref}` } }, [
      h("span", { className: "ml-mark" }),
      h("span", { className: "ml-logo" }, [serviceMark(m.service, 18)]),
      h("span", { className: "ml-text" }, [h("span", { className: "ml-name", text: m.name }), h("span", { className: "ml-facts", text: m.service.name })]),
      m.inUse ? h("span", { className: "mm-now", text: "In use" }) : null,
      m.problem !== undefined ? h("span", { className: "mm-problem", text: m.problem }) : null,
    ]);
    pick.tabIndex = tabbable ? 0 : -1;
    if (m.problem !== undefined && !m.inUse) pick.setAttribute("aria-disabled", "true");
    else if (!m.inUse) pick.addEventListener("click", guard(() => switchModel(deps.api, m.ref)));
    const drop = h("button", { className: "link", text: "Remove", attrs: { type: "button", "aria-label": `Remove ${m.name}`, "data-action": "remove", "data-focus": `remove ${m.ref}` } });
    drop.addEventListener("click", guard(() => listModel(deps.api, m, false)));
    return h("div", { className: "mm-row" }, [pick, m.inUse ? null : drop]);
  }

  function list(rows: readonly ModelRow[]): HTMLElement {
    const at = Math.max(0, rows.findIndex((r) => r.inUse));
    const box = h("div", { className: "ml-list mm-list", attrs: { role: "radiogroup", "aria-label": "My models", "aria-busy": String(busy) } }, rows.map((r, i) => modelRow(r, i === at)));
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
    const box = h("input", { attrs: { type: "checkbox", name: "my-model-tools", "data-focus": "tools" } });
    box.checked = ask.on;
    box.disabled = busy;
    box.addEventListener("change", guard(() => allowTools(deps.api, now.ref, box.checked)));
    return [
      h("label", { className: "check" }, [box, h("span", { text: `${now.name} can use Engine's tools` })]),
      ...(ask.on ? [h("p", { className: "warn", attrs: { "data-note": "tools-warning" }, text: TOOLS_WARNING })] : []),
    ];
  }

  function memoryCard(v: SettingsView, rows: readonly ModelRow[]): HTMLElement {
    const now = v.settings.models.memory;
    const extra = now !== null && !rows.some((r) => r.ref === now) ? [{ value: now, label: modelName(v, now) }] : [];
    const options = rows.map((r) => ({ value: r.ref, label: `${r.name} · ${r.service.name}`, disabled: r.problem !== undefined && r.ref !== now }));
    const pick = select("my-memory-model", [{ value: "", label: "Same as talking" }, ...options, ...extra], now ?? "", (ref) => guard(() => chooseMemoryModel(deps.api, ref === "" ? null : ref))(), busy);
    pick.setAttribute("aria-label", "Memory uses");
    pick.setAttribute("data-focus", "memory");
    return h("div", { className: "mm-part" }, [h("h2", { className: "card-title", text: "Memory uses" }), pick]);
  }

  function servicesCard(v: SettingsView): HTMLElement {
    const rows = connectedServices(v).map((s) =>
      h("div", { className: "mm-service" }, [h("span", { className: "ml-logo" }, [serviceMark(s, 18)]), h("span", { className: "ml-name", text: s.name }), h("span", { className: "ml-facts", text: s.note })]),
    );
    return h("div", { className: "mm-part" }, [
      h("h2", { className: "card-title", text: "Connected services" }),
      rows.length > 0 ? h("div", { className: "mm-services" }, rows) : h("p", { className: "hint", text: "Nothing is connected yet." }),
      link(rows.length > 0 ? "Connect another service" : "Connect a service", "connect", deps.onConnect),
    ]);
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
    ([...el.querySelectorAll<HTMLElement>("[data-focus]")].find((n) => n.dataset["focus"] === key) ?? el.querySelector<HTMLElement>('[data-action="add"]'))?.focus();
  }

  function draw(): void {
    if (adding !== undefined) {
      if (el.firstChild !== adding.el) el.replaceChildren(adding.el);
      return;
    }
    if (view === undefined) return;
    const focus = focused();
    const rows = modelRows(view);
    const note = failed ?? (rows.length > 0 ? switchNote(view) : undefined);
    el.replaceChildren(
      h("div", { className: "mm-part" }, [
        h("h2", { className: "card-title", text: "My models" }),
        h("p", { className: "hint", text: rows.length > 0 ? "Click one to talk with it. The conversation goes on, and the new model sees it." : "No model yet. Connect a service first." }),
        rows.length > 0 ? list(rows) : null,
        note !== undefined ? h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" }, text: note }) : null,
        ...toolsRow(view, rows.find((r) => r.inUse)),
        rows.length > 0 ? link("Add a model", "add", openAdd) : null,
      ]),
      ...(rows.length > 0 ? [memoryCard(view, rows)] : []),
      servicesCard(view),
    );
    if (focus !== undefined) focusOn(focus);
  }

  return {
    async refresh() {
      const mine = ++seq;
      const r = await loadSettings(deps.api);
      if (mine !== seq || busy || r.kind !== "ok") return;
      view = r.view;
      draw();
    },
    empty: () => view !== undefined && modelRows(view).length === 0,
  };
}
