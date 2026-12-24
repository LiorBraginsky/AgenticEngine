import { background } from "../lifecycle/background.js";
import { loadSettings, type SettingsApiDeps } from "../settings/api.js";
import { modelRows, serviceMark, type ModelRow } from "../settings/model-service.js";
import { switchModel, switchNote } from "../settings/my-models.js";
import { h } from "../settings/dom.js";
import type { SettingsView } from "../settings/types.js";

export interface ModelSwitchDeps {
  api: SettingsApiDeps;
  palette: { readonly root: HTMLElement; readonly input: HTMLInputElement; readonly statusSlot: HTMLElement };
  write<T>(task: () => Promise<T>): Promise<T>;
  openSettings(): void;
}

export interface ModelSwitch {
  open(): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
}

export function mountModelSwitch(deps: ModelSwitchDeps): ModelSwitch {
  const { root, input, statusSlot } = deps.palette;
  let view: SettingsView | undefined;
  let rows: ModelRow[] = [];
  let note: string | undefined;
  let busy = false;
  let seq = 0;

  const chip = h("button", { className: "ms-chip", attrs: { type: "button", "aria-haspopup": "menu", "aria-expanded": "false" } });
  const menu = h("div", { className: "ms-menu", attrs: { role: "menu", "aria-label": "My models" } });
  chip.tabIndex = -1;
  chip.hidden = true;
  menu.hidden = true;
  statusSlot.after(chip);
  root.appendChild(menu);

  const items = (): HTMLButtonElement[] => [...menu.querySelectorAll<HTMLButtonElement>("button")];

  function drawChip(): void {
    const now = rows.find((r) => r.inUse);
    chip.hidden = rows.length === 0;
    chip.replaceChildren(...(now !== undefined ? [serviceMark(now.service, 14)] : []), h("span", { className: "ms-name", text: now?.name ?? "Pick a model" }));
    chip.title = now !== undefined ? `${now.name} · ${now.service.name}. Click to switch.` : "Pick a model";
    chip.setAttribute("aria-label", now !== undefined ? `Model: ${now.name}. Switch model` : "Pick a model");
  }

  function item(m: ModelRow): HTMLElement {
    const b = h("button", { className: "ms-item", attrs: { type: "button", role: "menuitemradio", "aria-checked": String(m.inUse), "data-model": m.ref } }, [
      serviceMark(m.service, 18),
      h("span", { className: "ms-text" }, [h("span", { className: "ms-name", text: m.name }), h("span", { className: "ms-service", text: m.service.name })]),
      m.inUse ? h("span", { className: "ms-state", text: "In use" }) : m.problem !== undefined ? h("span", { className: "ms-state", text: m.problem }) : null,
    ]);
    if (m.problem !== undefined && !m.inUse) b.setAttribute("aria-disabled", "true");
    else b.addEventListener("click", () => (m.inUse ? close() : use(m.ref)));
    return b;
  }

  function drawMenu(): void {
    const at = items().findIndex((b) => b === document.activeElement);
    const more = h("button", { className: "ms-item ms-more", text: "Add or remove models…", attrs: { type: "button", role: "menuitem", "data-action": "settings" } });
    more.addEventListener("click", () => {
      close();
      deps.openSettings();
    });
    menu.replaceChildren(
      ...rows.map(item),
      ...(note !== undefined ? [h("p", { className: "ms-note ms-bad", attrs: { role: "alert" }, text: note })] : []),
      h("p", { className: "ms-note", text: "The conversation goes on, and the new model sees it." }),
      more,
    );
    menu.setAttribute("aria-busy", String(busy));
    if (at >= 0) items()[at]?.focus();
  }

  function take(v: SettingsView): void {
    view = v;
    rows = modelRows(v);
    drawChip();
    if (!menu.hidden) drawMenu();
  }

  function use(ref: string): void {
    if (busy) return;
    busy = true;
    note = undefined;
    drawMenu();
    background(deps.write(() => switchModel(deps.api, ref)).then((r) => {
      busy = false;
      seq++;
      note = r.kind === "failed" ? r.text : switchNote(r.view);
      if (r.kind === "ok") take(r.view);
      else if (!menu.hidden) drawMenu();
      if (note === undefined) close();
    }).finally(() => { busy = false; }), "palette/model-switch");
  }

  function close(): void {
    if (menu.hidden) return;
    const inside = menu.contains(document.activeElement);
    menu.hidden = true;
    note = undefined;
    chip.setAttribute("aria-expanded", "false");
    if (inside) input.focus();
  }

  function show(): void {
    note = view !== undefined ? switchNote(view) : undefined;
    menu.hidden = false;
    chip.setAttribute("aria-expanded", "true");
    drawMenu();
    (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0])?.focus();
  }

  async function refresh(): Promise<void> {
    const mine = ++seq;
    const r = await loadSettings(deps.api);
    if (mine === seq && !busy && r.kind === "ok") take(r.view);
  }

  chip.addEventListener("click", () => {
    if (menu.hidden) show();
    else close();
  });
  menu.addEventListener("keydown", (e) => {
    const all = items();
    const at = all.findIndex((b) => b === document.activeElement);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) all[(at + step + all.length) % all.length]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Node && !menu.contains(e.target) && !chip.contains(e.target)) close();
  });
  window.addEventListener("blur", close);
  window.addEventListener("focus", () => background(refresh(), "palette/model-switch"));
  background(refresh(), "palette/model-switch");

  return {
    refresh,
    close,
    async open() {
      await refresh();
      input.value = "";
      input.dispatchEvent(new window.Event("input"));
      if (rows.length === 0) deps.openSettings();
      else show();
    },
  };
}
