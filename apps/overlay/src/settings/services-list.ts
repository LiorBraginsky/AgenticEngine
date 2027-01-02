import { button, pressRow, status } from "../ui/index.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { TROUBLE_NAMES } from "./data-notice.js";
import { h, heading, refill, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { Known } from "./one-key.js";
import { macLine, type MacUse } from "./mac-row.js";
import { connectRows, KEY_PROBLEMS, LOCAL, NEW_SERVER, OWN_SERVER, serviceItem, serviceMark, serviceRows, usesLocal, type Service, type ServiceRow } from "./model-service.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import type { KeyTrouble } from "./remote-models.js";
import { canLine, doesLine, serviceIn, voiceConnectRows, voiceRows } from "./service-offer.js";
import type { EngineSettings, SettingsView } from "./types.js";

const ROW_MARK = 22;

export interface ServicesDeps {
  known(view: SettingsView): Known;
  hasServices(): boolean;
  troubleOf(provider: string): KeyTrouble["kind"] | undefined;
  mac(): MacUse;
  open(page: PageId, item?: PageItem): void;
}

export interface ServicesList {
  draw(view: SettingsView): HTMLElement;
  refresh(): void;
  saved(settings: EngineSettings): void;
}

interface DoorOptions {
  id: string;
  service: Service;
  sub: string;
  isProblem?: boolean;
  onClick(): void;
}

function door({ id, service, sub, isProblem = false, onClick }: DoorOptions): HTMLButtonElement {
  return pressRow({
    title: service.name, sub: isProblem ? status(sub, "warn") : sub, look: "door", lead: serviceMark(service, ROW_MARK), onClick,
    attrs: { name: `open ${id}`, "data-item": id, "data-service": service.name },
  });
}

export function createServicesList({ known, hasServices, troubleOf, mac, open }: ServicesDeps): ServicesList {
  const connect = setting("connect", button(nameOf("connect"), { kind: "link", className: "link", onClick: () => open("connect"), attrs: { name: "connect", "data-action": "connect" } }));
  const body = h("div", { className: "card-body" });
  const box = setting("services", h("section", { className: "card", attrs: { "data-section": "services" } }, [heading(nameOf("services"), connect), body]));
  const here = h("section", { className: "card", attrs: { "aria-label": nameOf("mac-models") } });
  const both = h("div", { className: "card-stack" }, [box, here]);
  let view: SettingsView | undefined;
  let shown = "";

  const problemOf = ({ key }: ServiceRow): string | undefined => {
    if (key === undefined) return undefined;
    const trouble = key.state === "present" ? troubleOf(key.provider) : undefined;
    return KEY_PROBLEMS[key.state] ?? (trouble === undefined ? undefined : TROUBLE_NAMES[trouble]);
  };

  function draw(v: SettingsView): void {
    const k = known(v);
    const own = serviceRows(v).map((row) => ({ row, problem: problemOf(row) }));
    const rows = [...own, ...voiceRows(k, hasServices())].map(({ row, problem }) => ({
      row, isProblem: problem !== undefined,
      sub: problem ?? doesLine(k, row.id),
    }));
    const macSub = macLine(mac(), usesLocal(v));
    const next = JSON.stringify([rows, macSub]);
    if (next === shown) return;
    shown = next;
    const local = door({ id: LOCAL, service: { name: nameOf("mac-models"), local: true }, sub: macSub, onClick: () => open("service", serviceItem(v, LOCAL)) });
    refill(body, [
      ...rows.map(({ row, sub, isProblem }) => door({
        id: row.id, service: row, sub, isProblem,
        onClick: () => open("service", serviceItem(v, row.id, serviceIn(known(v), row.id))),
      })),
    ]);
    refill(here, [h("div", { className: "card-body" }, [setting("mac-models", local)])]);
  }

  return {
    draw(next) {
      view = next;
      draw(next);
      return both;
    },
    refresh() {
      if (view !== undefined) draw(view);
    },
    saved(settings) {
      if (view !== undefined) view = { ...view, settings };
      this.refresh();
    },
  };
}

export function createConnectList({ known, open }: Pick<ServicesDeps, "known" | "open">): (view: SettingsView) => HTMLElement[] {
  let shown = "";
  let parts: HTMLElement[] = [];
  return (view) => {
    const k = known(view);
    const all = connectRows(view).map((r) => ({ ...r, sub: canLine(k, r.id) ?? r.note }));
    const isOwn = (r: { id: string }): boolean => r.id === CUSTOM_ENDPOINT;
    const voice = voiceConnectRows(k).map(({ id, service, sub }) => ({ ...service, id, sub }));
    const own = all.find(isOwn) ?? { id: NEW_SERVER, name: OWN_SERVER, sub: "Add another one" };
    const rows = [...all.filter((r) => !isOwn(r)), ...voice];
    const next = JSON.stringify([rows, own]);
    if (next !== shown) {
      const row = (r: (typeof rows)[number]): HTMLElement => door({ id: r.id, service: r, sub: r.sub, onClick: () => open("service", serviceItem(view, r.id, serviceIn(known(view), r.id))) });
      parts = [setting("service-list", h("section", { className: "card", attrs: { "aria-label": nameOf("service-list") } }, [...rows.map(row), setting("servers", row(own))]))];
    }
    shown = next;
    return parts;
  };
}
