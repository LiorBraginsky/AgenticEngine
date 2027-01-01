import { buildCatalogConnector, type CatalogEntry } from "./catalog.js";
import type { ApprovedCall, ApprovedCallOutcome, ConnectorOffer } from "./connector-plane.js";
import type { ConnectorManager } from "./manager.js";
import type { ConnectorStore } from "./store.js";
import type { Work } from "./work.js";

export interface EngineSwitch extends ConnectorOffer {
  isOn: boolean;
  turnOn: () => boolean;
}

export interface OffersOpts {
  store: ConnectorStore;
  connectors: Pick<ConnectorManager, "readyWithin">;
  catalog: readonly CatalogEntry[];
  work: Work;
  switches: () => EngineSwitch[];
}

export class Offers {
  constructor(private readonly o: OffersOpts) {}

  list(): ConnectorOffer[] {
    const on = new Set(this.o.store.list().filter((r) => r.enabled).map((r) => r.name));
    const own = this.o.switches().filter((s) => !s.isOn).map(({ id, name, ask, note, when }) => ({ id, name, ask, note, when }));
    const known = this.o.catalog.flatMap(({ id, name, offer }) => (offer === undefined || on.has(name) ? [] : [{ id, name, ...offer }]));
    return [...own, ...known];
  }

  async turnOn(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    const own = this.o.switches().find((s) => s.id === call.toolName);
    if (own) return own.isOn || own.turnOn() ? { ok: true, result: { content: [{ type: "text", text: `${own.name} is on. Its tool can be used now.` }] } } : { ok: false, error: "call_failed", message: `${own.name} could not be turned on` };
    const { store, connectors, work } = this.o;
    const entry = this.o.catalog.find((e) => e.id === call.toolName && e.offer !== undefined);
    if (!entry) return { ok: false, error: "not_found", message: "this connector is not in the catalog" };
    const { ended } = work;
    const known = store.list().find((r) => r.name === entry.name);
    const id = known?.id ?? (await this.add(entry));
    if (id === undefined) return { ok: false, error: "call_failed", message: `${entry.name} could not be turned on` };
    store.update(id, { enabled: true });
    if (!(await connectors.readyWithin(id, deadlineMs))) {
      store.update(id, { enabled: known?.enabled ?? false });
      return { ok: false, error: "call_failed", message: `${entry.name} did not start, so it stays off` };
    }
    if (work.ended === ended && call.threadId !== undefined && entry.whole_work) work.allow(call.threadId, id, store.instanceOf(id));
    return { ok: true, result: { content: [{ type: "text", text: `${entry.name} is on. Its tools can be used now.` }] } };
  }

  private async add(entry: CatalogEntry): Promise<string | undefined> {
    const built = buildCatalogConnector(entry, {});
    const added = built.ok ? await this.o.store.add(built.body, "manual", true) : undefined;
    return added?.ok ? added.record.id : undefined;
  }
}
