import { h, keeper, refill, setting } from "../settings/dom.js";
import type { PageItem } from "../settings/tabs.js";
import { appGrid, appMark, appTile, findBar, type IconName, type Segment } from "../ui/index.js";
import { DESKTOP_APP, type CatalogEntryView, type ConnectorView } from "./connectors-api.js";
import { drawn, saidLine } from "./drawn.js";
import type { View } from "./list.js";
import type { ConnectorStore } from "./store.js";

const KINDS = [
  { id: "work", title: "Work", holds: ["productivity", "payments"] },
  { id: "developers", title: "For developers", holds: ["developer", "knowledge", "files"] },
  { id: "more", title: "More", holds: [] },
] as const satisfies readonly { id: string; title: string; holds: readonly string[] }[];
type Kind = (typeof KINDS)[number]["id"];
const SOURCES: readonly Segment<Kind | "all">[] = [{ value: "all", label: "All" }, ...KINDS.map(({ id, title }) => ({ value: id, label: title }))];

export const OWN_WAYS = [
  { id: "desktop", title: `From ${DESKTOP_APP}`, sub: "Copies the ones you have there", icon: "file" },
  { id: "address", title: "By address", sub: "A server on the web", icon: "link" },
  { id: "command", title: "By command", sub: "A program on this Mac", icon: "code" },
] as const satisfies readonly { id: string; title: string; sub: string; icon: IconName }[];
export type OwnWay = (typeof OWN_WAYS)[number]["id"];

const kindOf = ({ category }: CatalogEntryView): Kind => KINDS.find(({ holds }) => (holds as readonly string[]).includes(category))?.id ?? "more";

export const itemOfEntry = (e: CatalogEntryView): PageItem => ({
  id: `entry ${e.id}`, label: e.name, sub: e.description, mark: () => appMark({ name: e.name, logo: e.logo, size: "page" }),
});

export interface AddDeps {
  store: ConnectorStore;
  onEntry(e: CatalogEntryView): void;
  onAdded(c: ConnectorView): void;
  onOwn(way: OwnWay): void;
}

export function mountAddPage(host: HTMLElement, { store, onEntry, onAdded, onOwn }: AddDeps): View {
  let source: Kind | "all" = "all";
  const keep = keeper();
  const said = saidLine(store);
  const body = setting("add-connector", h("div", { className: "cx-one" }));
  const find = findBar<Kind | "all">({
    label: "Find an app", name: "find-app", onSearch: () => draw(),
    source: { label: "Kind of app", name: "app-kind", options: SOURCES, value: source, onChange: (next) => { source = next; draw(); } },
  });

  const group = (title: string, tiles: readonly HTMLElement[]): HTMLElement => {
    const box = keep(`group ${title}`, "", () => h("section", { className: "cx-kind", attrs: { "aria-label": title } }, [h("h2", { className: "card-title", text: title }), appGrid()]));
    const grid = box.lastElementChild;
    if (grid instanceof HTMLElement) refill(grid, tiles);
    return box;
  };

  function tile(e: CatalogEntryView): HTMLElement {
    const added = store.addedFrom(e.id);
    const sub = added === undefined ? (e.short ?? e.description) : "Already added";
    return keep(e.id, [e.name, sub], () => appTile({
      mark: appMark({ name: e.name, logo: e.logo }), title: e.name, sub, attrs: { "data-item": `entry ${e.id}`, name: `app ${e.id}` },
      onClick: () => {
        const mine = store.addedFrom(e.id);
        if (mine === undefined) onEntry(e);
        else onAdded(mine);
      },
    }));
  }

  const own = (): HTMLElement => group("Not in the list", OWN_WAYS.map(({ id, title, sub, icon }) => keep(`own ${id}`, "", () =>
    appTile({ mark: appMark({ name: title, icon }), title, sub, attrs: { "data-item": `own ${id}`, name: `own ${id}` }, onClick: () => onOwn(id) }))));

  function draw(): void {
    said.show();
    const words = find.text().toLowerCase();
    const found = (store.catalog() ?? []).filter((e) => `${e.name} ${e.short ?? ""} ${e.description}`.toLowerCase().includes(words));
    const groups = KINDS.filter(({ id }) => source === "all" || source === id)
      .map(({ id, title }) => ({ title, entries: found.filter((e) => kindOf(e) === id) }))
      .filter(({ entries }) => entries.length > 0)
      .map(({ title, entries }) => group(title, entries.map(tile)));
    const none = store.catalog() === undefined ? store.noCatalog() : groups.length === 0 ? "No app found. You can add it yourself." : "";
    const note = keep("none", none, () => h("p", { className: "cx-none", text: none, attrs: { role: "status" } }));
    refill(body, [...(none === "" ? [] : [note]), ...groups, own()]);
  }

  host.append(setting("add-connector", find.el), said.el, body);
  const view = drawn(store, host, draw);
  view.now();
  return view;
}
