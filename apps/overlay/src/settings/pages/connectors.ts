import { mountAddOnePage } from "../../connectors/add-one.js";
import { mountAddOwnPage } from "../../connectors/add-own.js";
import { itemOfEntry, mountAddPage, OWN_WAYS } from "../../connectors/add.js";
import type { ConnectorView } from "../../connectors/connectors-api.js";
import { itemOf, mountConnectorList } from "../../connectors/list.js";
import { mountConnectorPage } from "../../connectors/one.js";
import { connectorStore, type ConnectorStore } from "../../connectors/store.js";
import { background } from "../../lifecycle/background.js";
import type { InnerId } from "../page-list.js";
import type { PageItem } from "../tabs.js";
import { screenSection } from "../sections-screen.js";
import { lead, panelRoot, type PageContext, type PageHooks, type SettingsPage } from "./page.js";

const stores = new WeakMap<PageContext, ConnectorStore>();

function storeOf(ctx: PageContext): ConnectorStore {
  const made = stores.get(ctx) ?? connectorStore({ api: ctx.api });
  stores.set(ctx, made);
  return made;
}

function whileShown(store: ConnectorStore, open: (item?: PageItem) => void, clear: () => void = () => undefined): Pick<PageHooks, "onOpen" | "onLeave"> {
  let isShown = false;
  return {
    onOpen(item) {
      isShown = true;
      open(item);
    },
    onLeave() {
      if (!isShown) return;
      isShown = false;
      store.hush();
      clear();
    },
  };
}

const openOne = (ctx: PageContext) => (c: ConnectorView): void => ctx.open("connector", itemOf(c));

function goBack(ctx: PageContext, text: string): void {
  ctx.open("connectors");
  storeOf(ctx).say(text);
  if (document.getElementById("settings-sidebar")?.contains(document.activeElement) !== true) document.querySelector<HTMLElement>('#connectors-root [name="add-connector"]')?.focus({ preventScroll: true });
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
    return { onFocus: refresh, ...whileShown(store, () => undefined) };
  },
};

const ENTRY = /^entry /;
const OWN = /^own /;

export const connectorPages = {
  connector: {
    mount(host, ctx) {
      const store = storeOf(ctx);
      const page = mountConnectorPage(host, { store, head: ctx.head, onRemoved: (name) => goBack(ctx, `Removed ${name}.`) });
      return whileShown(store, (item) => { if (item !== undefined) page.show(item.id); }, page.leave);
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
      return whileShown(store, () => background(store.readCatalog(), "settings"));
    },
  },
  "new-connector": {
    mount(host, ctx) {
      const page = mountAddOnePage(host, { store: storeOf(ctx), onAdded: openOne(ctx) });
      return whileShown(storeOf(ctx), (item) => { if (item !== undefined) page.show(item.id.replace(ENTRY, "")); }, page.leave);
    },
  },
  "own-connector": {
    mount(host, ctx) {
      const page = mountAddOwnPage(host, {
        store: storeOf(ctx), onAdded: openOne(ctx),
        onBrought: (count, left) => goBack(ctx, `Copied ${count}. ${count === 1 ? "It is" : "They are"} turned off for now. ${left}`.trim()),
      });
      return whileShown(storeOf(ctx), (item) => {
        const way = OWN_WAYS.find((w) => w.id === item?.id.replace(OWN, ""));
        if (way !== undefined) page.show(way.id);
      }, page.leave);
    },
  },
} as const satisfies Partial<Record<InnerId, SettingsPage>>;
