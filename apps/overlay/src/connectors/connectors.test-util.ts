import { mountAddOnePage } from "./add-one.js";
import { mountAddOwnPage } from "./add-own.js";
import { mountAddPage, type OwnWay } from "./add.js";
import type { CatalogEntryView, ConnectorView, Policy } from "./connectors-api.js";
import { mountConnectorList } from "./list.js";
import { mountConnectorPage, type OneView } from "./one.js";
import { connectorStore, type ConnectorStore } from "./store.js";

export interface Req { method: string; path: string; body: unknown }
export type Answer = (r: Req) => Response | Promise<Response>;

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
export const gone = (): Response => new Response(null, { status: 204 });
export const afterClick = (): Promise<void> => new Promise((next) => setTimeout(next, 5));

export const connector = (id: string, policy: Policy = "ask", more: Partial<ConnectorView> = {}): ConnectorView => ({
  id, name: id, enabled: true, source: "manual", status: "ready",
  transport: { type: "http", url: `https://${id}.example.com/mcp` },
  tools: [{ name: "search", policy, read_only: false, has_app: false }],
  ...more,
});

export const entry = (id: string, more: Partial<CatalogEntryView> = {}): CatalogEntryView => ({
  id, name: id, description: `About ${id}.`, short: `Short ${id}`, category: "productivity",
  transport: { type: "http", url: `https://${id}.example.com/mcp` }, params: [], auth: { type: "none" },
  docs_url: "https://docs.example.com", added_id: null, ...more,
});

export async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 4_000; !done(); await new Promise((next) => setTimeout(next, 1))) if (Date.now() > end) throw new Error("it did not happen");
}

export const q = <T extends Element = HTMLElement>(at: ParentNode, sel: string): T => {
  const found = at.querySelector<T>(sel);
  if (found === null) throw new Error(`missing ${sel}`);
  return found;
};

export const fire = (at: EventTarget, type: string): void => void at.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }) as unknown as Event);

export interface Pick { value(): string; pick(value: Policy): void; el: HTMLElement }
export function pickOf(at: ParentNode, id: string, key: string): Pick {
  const inputs = (): HTMLInputElement[] => [...at.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((i) => i.name === `policy ${id} ${key}`);
  const first = inputs()[0];
  if (first === undefined) throw new Error(`no permission ${id} ${key}`);
  return {
    el: first,
    value: () => inputs().find((i) => i.checked)?.value ?? "",
    pick(value) {
      const input = inputs().find((i) => i.value === value);
      if (input === undefined) throw new Error(`no choice ${value}`);
      input.checked = true;
      fire(input, "change");
    },
  };
}

export interface World {
  engine: { connectors: ConnectorView[]; catalog?: CatalogEntryView[] };
  reqs: Req[];
  store: ConnectorStore;
  list: HTMLElement;
  add: HTMLElement;
  addOne: HTMLElement;
  addOwn: HTMLElement;
  opened: string[];
  head: HTMLElement;
  page(id: string): HTMLElement;
  view(id: string): OneView;
  showEntry(id: string): void;
  showOwn(way: OwnWay): void;
  leaveEntry(): void;
  leaveOwn(): void;
  said(): string;
  sent(method: string): Req[];
  stop(): void;
}

export interface WorldOptions {
  connectors?: ConnectorView[];
  catalog?: CatalogEntryView[];
  routes?: Readonly<Record<string, Answer>>;
  now?: () => number;
  scheduleSettle?: (relist: () => void) => () => void;
}

export function world({ connectors = [], catalog, routes = {}, now, scheduleSettle }: WorldOptions = {}): World {
  const engine: World["engine"] = { connectors, ...(catalog === undefined ? {} : { catalog }) };
  const reqs: Req[] = [];
  const store = connectorStore({
    ...(scheduleSettle === undefined ? {} : { scheduleSettle }),
    api: {
      baseUrl: "http://127.0.0.1:7777", token: "tok-test",
      fetchFn: async (url, init) => {
        const req: Req = { method: init?.method ?? "GET", path: new URL(url).pathname, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown };
        reqs.push(req);
        const own = routes[`${req.method} ${req.path}`] ?? routes[req.method];
        if (own !== undefined) return own(req);
        if (req.path === "/connectors" && req.method === "GET") return json({ connectors: engine.connectors });
        if (req.path === "/connectors/catalog" && engine.catalog !== undefined) return json({ catalog: engine.catalog });
        return json({ error: "not_found" }, 404);
      },
    },
  });
  const host = (): HTMLElement => {
    const el = document.createElement("div");
    document.body.append(el);
    return el;
  };
  const opened: string[] = [];
  const open = (c: ConnectorView): void => void opened.push(c.id);
  const [list, add, addOne, addOwn, head] = [host(), host(), host(), host(), host()];
  const pages = new Map<string, { el: HTMLElement; view: OneView }>();
  const views = [
    mountConnectorList(list, { store, onAdd: () => opened.push("add"), onOpen: open }),
    mountAddPage(add, { store, onEntry: (e) => opened.push(`entry ${e.id}`), onAdded: open, onOwn: (way) => opened.push(`own ${way}`) }),
  ];
  const one = mountAddOnePage(addOne, { store, onAdded: open });
  const own = mountAddOwnPage(addOwn, { store, onAdded: open, onBrought: (count, left) => opened.push(`brought ${count} ${left}`.trim()) });
  const pageOf = (id: string): { el: HTMLElement; view: OneView } => {
    const had = pages.get(id);
    if (had !== undefined) return had;
    const el = host();
    const view = mountConnectorPage(el, { store, head, onRemoved: (name) => opened.push(`removed ${name}`), ...(now === undefined ? {} : { now }) });
    view.show(id);
    pages.set(id, { el, view });
    return { el, view };
  };
  return {
    engine, reqs, store, list, add, addOne, addOwn, opened, head,
    page: (id) => pageOf(id).el,
    view: (id) => pageOf(id).view,
    showEntry: one.show,
    showOwn: own.show,
    leaveEntry: one.leave,
    leaveOwn: own.leave,
    said: () => q(list, ".cx-said").textContent,
    sent: (method) => reqs.filter((r) => r.method === method),
    stop() {
      for (const v of [...views, one, own, ...[...pages.values()].map((p) => p.view)]) v.stop();
      store.stop();
      document.body.replaceChildren();
    },
  };
}
