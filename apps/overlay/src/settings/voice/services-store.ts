import type { VoiceServiceReason, VoiceServiceView, VoiceServiceVoicesReply } from "@agentic/contracts";
import { background } from "../../lifecycle/background.js";
import type { SettingsApiDeps } from "../api.js";
import { loadServiceVoices, loadVoiceServices } from "./api.js";

const SEARCH_WAIT_MS = 250;

export type CloudVoiceRow = Extract<VoiceServiceVoicesReply, { reachable: true }>["voices"][number];

export interface VoicePage {
  rows: CloudVoiceRow[];
  loading: boolean;
  next?: string | undefined;
  problem?: VoiceServiceReason;
}

export interface ServicesDeps {
  api: SettingsApiDeps;
  onChange(): void;
  onVoices(): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface ServicesStore {
  list(): VoiceServiceView[];
  loaded(): boolean;
  refresh(): Promise<void>;
  query(): string;
  search(services: readonly string[], q: string, wait?: boolean): void;
  more(service: string): void;
  voices(service: string): VoicePage;
  destroy(): void;
}

const EMPTY: VoicePage = { rows: [], loading: false };

export function createServices(deps: ServicesDeps): ServicesStore {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let list: VoiceServiceView[] | null = null;
  let pages = new Map<string, VoicePage>();
  let query = "";
  let search = 0;
  let asked = 0;
  let timer: unknown = null;

  async function load(service: string, cursor?: string): Promise<void> {
    const mine = search;
    const before = pages.get(service) ?? EMPTY;
    pages.set(service, { ...before, loading: true });
    const reply = await loadServiceVoices(deps.api, service, query, cursor);
    if (mine !== search) return;
    pages.set(service, reply.reachable
      ? { rows: [...(cursor === undefined ? [] : before.rows), ...reply.voices], next: reply.next, loading: false }
      : { rows: before.rows, loading: false, problem: reply.reason });
    deps.onVoices();
  }

  const loadAll = (services: readonly string[]): void => {
    for (const s of services) background(load(s), "settings/voice/services-store");
  };

  function cancel(): void {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  return {
    list: () => list ?? [],
    loaded: () => list !== null,
    async refresh() {
      const mine = ++asked;
      const next = await loadVoiceServices(deps.api);
      if (mine !== asked || next === null || JSON.stringify(next) === JSON.stringify(list)) return;
      list = next;
      deps.onChange();
    },
    query: () => query,
    search(services, q, wait = false) {
      cancel();
      search++;
      query = q;
      pages = new Map(services.map((s) => [s, { ...(pages.get(s) ?? EMPTY), loading: true }]));
      if (!wait) return loadAll(services);
      timer = setTimer(() => {
        timer = null;
        loadAll(services);
      }, SEARCH_WAIT_MS);
    },
    more(service) {
      const page = pages.get(service);
      if (page?.next === undefined || page.loading) return;
      background(load(service, page.next), "settings/voice/services-store");
      deps.onVoices();
    },
    voices: (service) => pages.get(service) ?? EMPTY,
    destroy() {
      asked++;
      search++;
      cancel();
    },
  };
}
