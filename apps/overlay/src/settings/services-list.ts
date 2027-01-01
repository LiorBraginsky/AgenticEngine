import { badge, button, pressRow, status } from "../ui/index.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { dataBadge, dataOf } from "./data-line.js";
import { TROUBLE_NAMES } from "./data-notice.js";
import { h, heading, refill, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { Known } from "./one-key.js";
import { macLine, type MacUse } from "./mac-row.js";
import { connectRows, KEY_PROBLEMS, LOCAL, NEW_SERVER, OWN_SERVER, serviceItem, serviceMark, serviceRows, usesLocal, type Service, type ServiceRow } from "./model-service.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import type { KeyTrouble, ServiceState } from "./remote-models.js";
import { canLine, doesLine, serviceIn, voiceConnectRows, voiceRows } from "./service-offer.js";
import type { EngineSettings, SettingsView } from "./types.js";

const ROW_MARK = 22;

export interface ServicesDeps {
  known(view: SettingsView): Known;
  hasServices(): boolean;
  stateOf(provider: string): ServiceState;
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
  data?: string;
  onClick(): void;
}

function door({ id, service, sub, isProblem = false, data = "", onClick }: DoorOptions): HTMLButtonElement {
  return pressRow({
    title: service.name, sub: isProblem ? status(sub, "warn") : sub, look: "door", lead: serviceMark(service, ROW_MARK), aside: data === "" ? null : badge(data), onClick,
    attrs: { name: `open ${id}`, "data-item": id, "data-service": service.name },
  });
}

export function createServicesList({ known, hasServices, stateOf, troubleOf, mac, open }: ServicesDeps): ServicesList {
  const connect = setting("connect", button(nameOf("connect"), { kind: "link", className: "link", onClick: () => open("connect"), attrs: { name: "connect", "data-action": "connect" } }));
  const body = h("div", { className: "card-body" });
  const box = setting("services", h("section", { className: "card", attrs: { "data-section": "services" } }, [heading(nameOf("services"), connect), body]));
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
      row, isProblem: problem !== undefined, data: dataBadge(dataOf(k, row.id, stateOf(row.id), hasServices())),
      sub: problem ?? doesLine(k, row.id),
    }));
    const macSub = macLine(mac(), usesLocal(v));
    const next = JSON.stringify([rows, macSub]);
    if (next === shown) return;
    shown = next;
    const local = door({ id: LOCAL, service: { name: nameOf("mac-models"), local: true }, sub: macSub, onClick: () => open("service", serviceItem(v, LOCAL)) });
    refill(body, [
      ...rows.map(({ row, sub, isProblem, data }) => door({
        id: row.id, service: row, sub, isProblem, data,
        onClick: () => open("service", serviceItem(v, row.id, serviceIn(known(v), row.id))),
      })),
      setting("mac-models", local),
    ]);
  }

  return {
    draw(next) {
      view = next;
      draw(next);
      return box;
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

export function createConnectList({ known, hasServices, stateOf, open }: Pick<ServicesDeps, "known" | "hasServices" | "stateOf" | "open">): (view: SettingsView) => HTMLElement[] {
  let shown = "";
  let parts: HTMLElement[] = [];
  return (view) => {
    const k = known(view);
    const all = connectRows(view).map((r) => ({ ...r, sub: canLine(k, r.id) ?? r.note, data: dataBadge(dataOf(k, r.id, stateOf(r.id), hasServices())) }));
    const isOwn = (r: { id: string }): boolean => r.id === CUSTOM_ENDPOINT;
    const voice = voiceConnectRows(k).map(({ id, service, sub }) => ({ ...service, id, sub, data: dataBadge(dataOf(k, id, stateOf(id), hasServices())) }));
    const own = all.find(isOwn) ?? { id: NEW_SERVER, name: OWN_SERVER, sub: "Add another one", data: "" };
    const rows = [...all.filter((r) => !isOwn(r)), ...voice];
    const next = JSON.stringify([rows, own]);
    if (next !== shown) {
      const row = (r: (typeof rows)[number]): HTMLElement => door({ id: r.id, service: r, sub: r.sub, data: r.data, onClick: () => open("service", serviceItem(view, r.id, serviceIn(known(view), r.id))) });
      parts = [setting("service-list", h("section", { className: "card", attrs: { "aria-label": nameOf("service-list") } }, [...rows.map(row), setting("servers", row(own))]))];
    }
    shown = next;
    return parts;
  };
}
