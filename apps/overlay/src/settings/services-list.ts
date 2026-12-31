import { button, icon, pressRow, status } from "../ui/index.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { TROUBLE_NAMES } from "./data-notice.js";
import { block, h, heading, refill, setting } from "./dom.js";
import { nameOf, type SettingId } from "./index-of-settings.js";
import type { Known } from "./one-key.js";
import { macLine, type MacUse } from "./mac-row.js";
import { connectRows, KEY_PROBLEMS, LOCAL, serviceItem, serviceMark, serviceRows, usesLocal, type ConnectRow, type Service, type ServiceRow } from "./model-service.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import type { KeyTrouble } from "./remote-models.js";
import { doesLine, voiceServices } from "./service-offer.js";
import type { SettingsView } from "./types.js";
import { listed } from "./voice/choices.js";

const ROW_MARK = 22;

export interface ServicesDeps {
  known(view: SettingsView): Known;
  troubleOf(provider: string): KeyTrouble["kind"] | undefined;
  mac(): MacUse;
  open(page: PageId, item?: PageItem): void;
  reveal(id: SettingId): void;
}

export interface ServicesList {
  draw(view: SettingsView): HTMLElement;
  refresh(): void;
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

export function createServicesList({ known, troubleOf, mac, open, reveal }: ServicesDeps): ServicesList {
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
    const rows = serviceRows(v).map((row) => {
      const problem = problemOf(row);
      return { row, sub: problem ?? (row.at === "servers" ? "In Advanced" : doesLine(known(v), row.id)), isProblem: problem !== undefined };
    });
    const macSub = macLine(mac(), usesLocal(v));
    const next = JSON.stringify([rows, macSub]);
    if (next === shown) return;
    shown = next;
    const local = door({ id: LOCAL, service: { name: nameOf("mac-models"), local: true }, sub: macSub, onClick: () => open("service", serviceItem(v, LOCAL)) });
    refill(body, [
      ...rows.map(({ row, sub, isProblem }) => door({
        id: row.id, service: row, sub, isProblem,
        onClick: () => (row.at === "servers" ? reveal("servers") : open("service", serviceItem(v, row.id))),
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
  };
}

export function createConnectList({ known, open, reveal }: Pick<ServicesDeps, "known" | "open" | "reveal">): (view: SettingsView) => HTMLElement[] {
  let shown = "";
  let parts: HTMLElement[] = [];
  return (view) => {
    const rows = connectRows(view);
    const voiceOnly = listed(voiceServices(known(view)).map((s) => s.label));
    const next = JSON.stringify([rows, voiceOnly]);
    if (next !== shown) parts = connectParts(view, rows, voiceOnly, { open, reveal });
    shown = next;
    return parts;
  };
}

function connectParts(view: SettingsView, rows: readonly ConnectRow[], voiceOnly: string, { open, reveal }: Pick<ServicesDeps, "open" | "reveal">): HTMLElement[] {
  const doors = (isOwn: boolean): HTMLElement[] =>
    rows.filter((r) => (r.id === CUSTOM_ENDPOINT) === isOwn).map((r) => door({ id: r.id, service: r, sub: r.note, onClick: () => open("service", serviceItem(view, r.id)) }));
  const voice = pressRow({ title: voiceOnly, sub: "Connect them on Voice and language", look: "door", lead: icon("wave", ROW_MARK), onClick: () => reveal("voice-setup"), attrs: { name: "voice-services" } });
  const part = (title: string, children: readonly HTMLElement[]): HTMLElement | null => (children.length === 0 ? null : block(title, [...children]));
  const services = doors(false);
  return [
    services.length === 0 ? null : h("section", { className: "card", attrs: { "aria-label": nameOf("service-list") } }, services),
    part("Only for voice", voiceOnly === "" ? [] : [voice]),
    part("Something else", doors(true)),
  ].filter((n) => n !== null).map((n) => setting("service-list", n));
}
