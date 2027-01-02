import { mountAddOnePage } from "../../connectors/add-one.js";
import { mountAddOwnPage } from "../../connectors/add-own.js";
import { itemOfEntry, mountAddPage, OWN_WAYS } from "../../connectors/add.js";
import type { ConnectorView } from "../../connectors/connectors-api.js";
import { itemOf, mountConnectorList } from "../../connectors/list.js";
import { mountConnectorPage } from "../../connectors/one.js";
import { connectorStore, type ConnectorStore } from "../../connectors/store.js";
import { background } from "../../lifecycle/background.js";
import type { InnerId } from "../page-list.js";
import { screenSection } from "../sections-screen.js";
import { lead, panelRoot, type PageContext, type SettingsPage } from "./page.js";

const stores = new WeakMap<PageContext, ConnectorStore>();

function storeOf(ctx: PageContext): ConnectorStore {
  const made = stores.get(ctx) ?? connectorStore({ api: ctx.api });
  stores.set(ctx, made);
  return made;
}

function leave(store: ConnectorStore, clear: () => void): void {
  store.hush();
  clear();
}

const openOne = (ctx: PageContext) => (c: ConnectorView): void => ctx.open("connector", itemOf(c));

function goBack(ctx: PageContext, text: string): void {
  ctx.open("connectors");
  storeOf(ctx).say(text);
}

export const connectors: SettingsPage = {
  cards: (_view, draft, _ui, cb) => [screenSection(draft, cb)],
  mount(host, ctx) {
    const store = storeOf(ctx);
    const root = panelRoot("connectors-root", "Connectors");
    host.prepend(lead("What Engine can read and use for you."));
    host.append(root);
    mountConnectorList(root, { store, onAdd: () => ctx.open("add-connector"), onOpen: openOne(ctx) });
    const refresh = (): void => background(store.refresh(), "settings");
    refresh();
    return { onFocus: refresh, onLeave: store.hush };
  },
};

const ENTRY = /^entry /;
const OWN = /^own /;

export const connectorPages = {
  connector: {
    mount(host, ctx) {
      const store = storeOf(ctx);
      const page = mountConnectorPage(host, { store, head: ctx.head, onRemoved: (name) => goBack(ctx, `Removed ${name}.`) });
      return {
        onOpen: (item) => { if (item !== undefined) page.show(item.id); },
        onLeave: () => leave(storeOf(ctx), page.leave),
      };
    },
  },
  "add-connector": {
    mount(host, ctx) {
      const store = storeOf(ctx);
      mountAddPage(host, {
        store,
        onEntry: (e) => ctx.open("new-connector", itemOfEntry(e)),
        onAdded: openOne(ctx),
        onOwn: (way) => ctx.open("own-connector", { id: `own ${way}`, label: OWN_WAYS.find((w) => w.id === way)?.title ?? "" }),
      });
      return { onOpen: () => background(store.readCatalog(), "settings"), onLeave: store.hush };
    },
  },
  "new-connector": {
    mount(host, ctx) {
      const page = mountAddOnePage(host, { store: storeOf(ctx), onAdded: openOne(ctx) });
      return {
        onOpen: (item) => { if (item !== undefined) page.show(item.id.replace(ENTRY, "")); },
        onLeave: () => leave(storeOf(ctx), page.leave),
      };
    },
  },
  "own-connector": {
    mount(host, ctx) {
      const page = mountAddOwnPage(host, {
        store: storeOf(ctx), onAdded: openOne(ctx),
        onBrought: (count) => goBack(ctx, `Copied ${count}. ${count === 1 ? "It is" : "They are"} turned off for now.`),
      });
      return {
        onOpen: (item) => {
          const way = OWN_WAYS.find((w) => w.id === item?.id.replace(OWN, ""));
          if (way !== undefined) page.show(way.id);
        },
        onLeave: () => leave(storeOf(ctx), page.leave),
      };
    },
  },
} as const satisfies Partial<Record<InnerId, SettingsPage>>;
