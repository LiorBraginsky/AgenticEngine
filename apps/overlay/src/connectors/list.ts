import { background } from "../lifecycle/background.js";
import { h, heading, keeper, refill, setting } from "../settings/dom.js";
import { nameOf } from "../settings/index-of-settings.js";
import type { PageItem } from "../settings/tabs.js";
import { appGrid, appMark, appTile, button } from "../ui/index.js";
import type { ConnectorView } from "./connectors-api.js";
import { drawn, saidLine } from "./drawn.js";
import type { ConnectorStore } from "./store.js";
import { aboutText, stateText } from "./words.js";

export const itemOf = (c: ConnectorView): PageItem => ({
  id: c.id, label: c.name, sub: aboutText(c), mark: () => appMark({ name: c.name, logo: c.origin?.logo, size: "page" }),
});

export interface ListDeps {
  store: ConnectorStore;
  onAdd(): void;
  onOpen(c: ConnectorView): void;
}

export interface View {
  stop(): void;
}

export function mountConnectorList(host: HTMLElement, { store, onAdd, onOpen }: ListDeps): View {
  const add = setting("add-connector", button(nameOf("add-connector"), { onClick: onAdd, attrs: { name: "add-connector" } }));
  const said = saidLine(store);
  const grid = setting("connector-tools", appGrid());
  grid.classList.add("cx-grid");
  const none = h("p", { className: "cx-none", text: "No connectors yet." });
  const keep = keeper();

  function tile(c: ConnectorView): HTMLElement {
    const [sub, { logo }] = [stateText(c), c.origin ?? {}];
    return keep(c.id, [c.name, sub, logo], () => appTile({
      mark: appMark({ name: c.name, logo }), title: c.name, sub,
      attrs: { "data-item": c.id, name: `connector ${c.id}` },
      end: c.status === "needs_auth" ? button("Sign in", { kind: "connect", attrs: { name: `sign-in ${c.id}`, "aria-label": `Sign in to ${c.name}` }, onClick: () => background(store.signIn(c.id), "connectors/list") }) : null,
      onClick: () => {
        const now = store.find(c.id);
        if (now !== undefined) onOpen(now);
      },
    }));
  }

  const draw = (): void => {
    const all = store.list();
    said.show();
    none.hidden = all === undefined || all.length > 0;
    refill(grid, (all ?? []).map(tile));
  };
  setting("connectors", host).append(heading("Connected", add), said.el, none, grid);
  const view = drawn(store, host, draw, () => add);
  view.now();
  return view;
}
