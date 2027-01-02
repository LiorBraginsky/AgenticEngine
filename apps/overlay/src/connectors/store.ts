import { background } from "../lifecycle/background.js";
import {
  addConnector, addFromCatalog, checkConnector, confirmDesktopImport, deleteConnector, describeFailure, listCatalog, listConnectors, openLink,
  previewDesktopImport, startOAuth, updateConnector,
  type ApiResult, type CatalogAddRequest, type CatalogEntryView, type ConnectorPatch, type ConnectorsApiDeps, type ConnectorView, type ImportCandidate, type NewConnector,
} from "./connectors-api.js";

const SETTLE_MS = 1500;
const MAX_SETTLE_RELISTS = 10;
const PLACE = "connectors/store";

export interface StoreDeps {
  api: ConnectorsApiDeps;
  scheduleSettle?: (fn: () => void) => () => void;
}

export interface Said {
  text: string;
  isError: boolean;
}

export interface Brought {
  imported: readonly string[];
  skipped: readonly string[];
}

export interface ConnectorStore {
  list(): readonly ConnectorView[] | undefined;
  find(id: string): ConnectorView | undefined;
  catalog(): readonly CatalogEntryView[] | undefined;
  noCatalog(): string;
  addedFrom(entry: string): ConnectorView | undefined;
  said(): Said;
  say(text: string, isError?: boolean): void;
  hush(): void;
  isChecking(id: string): boolean;
  watch(draw: () => void): () => void;
  refresh(): Promise<void>;
  readCatalog(): Promise<void>;
  save(id: string, patch: ConnectorPatch): void;
  check(id: string): Promise<void>;
  signIn(id: string): Promise<void>;
  add(body: NewConnector): Promise<ConnectorView | undefined>;
  addListed(entry: string, values: CatalogAddRequest): Promise<ConnectorView | undefined>;
  remove(id: string): Promise<boolean>;
  preview(): Promise<readonly ImportCandidate[] | undefined>;
  bring(names: string[]): Promise<Brought | undefined>;
  visit(url: string): Promise<void>;
  stop(): void;
}

interface Save {
  id: string;
  patch: ConnectorPatch;
}

function withPatch(c: ConnectorView, { enabled, tools = {}, default_tools: usual = [] }: ConnectorPatch): ConnectorView {
  const isOn = enabled ?? c.enabled;
  return {
    ...c,
    enabled: isOn,
    status: isOn ? (c.status === "disabled" ? "connecting" : c.status) : "disabled",
    tools: c.tools.map((t) => ({ ...t, policy: (Object.hasOwn(tools, t.name) ? tools[t.name] : undefined) ?? (usual.includes(t.name) ? (t.read_only ? "auto" : "ask") : t.policy) })),
    ...(c.default_tools === undefined ? {} : { default_tools: [...c.default_tools.filter((name) => !Object.hasOwn(tools, name)), ...usual] }),
  };
}

export function connectorStore({ api, scheduleSettle }: StoreDeps): ConnectorStore {
  const later = scheduleSettle ?? ((fn: () => void) => {
    const timer = setTimeout(fn, SETTLE_MS);
    return () => clearTimeout(timer);
  });
  const watchers = new Set<() => void>();
  const checking = new Set<string>();
  const signing = new Set<string>();
  let stored: readonly ConnectorView[] | undefined;
  let entries: readonly CatalogEntryView[] | undefined;
  let noEntries = "";
  let saves: readonly Save[] = [];
  let queue: Promise<void> = Promise.resolve();
  let isUnsaved = false;
  let isListLost = false;
  let said: Said = { text: "", isError: false };
  let told: "action" | "refused" | "away" = "action";
  let listSeq = 0;
  let rowSeq = 0;
  let settled = 0;
  let cancelSettle: (() => void) | undefined;
  let isStopped = false;

  const changed = (): void => { if (!isStopped) for (const draw of watchers) draw(); };
  function say(text: string, isError = false): void {
    told = "action";
    said = { text, isError };
    changed();
  }
  function sayRefused(text: string): void {
    say(text, true);
    told = "refused";
  }
  function sayAway(text: string): void {
    if (told !== "away" && said.isError) return;
    say(text, true);
    told = "away";
  }

  const list = (): readonly ConnectorView[] | undefined => stored?.map((c) => saves.reduce((one, { id, patch }) => (id === one.id ? withPatch(one, patch) : one), c));
  const find = (id: string): ConnectorView | undefined => list()?.find((c) => c.id === id);
  const nameOf = (id: string): string => find(id)?.name ?? "the connector";

  function settle(): void {
    cancelSettle?.();
    cancelSettle = undefined;
    if (isStopped) return;
    const isPending = isListLost || (stored ?? []).some((c) => c.enabled && (c.status === "connecting" || c.status === "idle"));
    if (!isPending) settled = 0;
    else if (settled < MAX_SETTLE_RELISTS) {
      settled++;
      cancelSettle = later(() => {
        cancelSettle = undefined;
        background(reload(), PLACE);
      });
    }
  }

  async function reload(): Promise<"listed" | "failed" | "superseded"> {
    const seq = ++listSeq;
    const rowsThen = rowSeq;
    const r = await listConnectors(api);
    if (seq !== listSeq || isStopped) return "superseded";
    if (r.kind === "ok" && rowsThen !== rowSeq) return reload();
    if (r.kind !== "ok") {
      isListLost = true;
      sayAway(describeFailure(r));
      settle();
      return "failed";
    }
    isListLost = false;
    stored = r.data;
    if (told === "away") say("");
    else changed();
    settle();
    return "listed";
  }

  function put(view: ConnectorView): void {
    rowSeq++;
    stored = stored?.map((c) => (c.id === view.id ? view : c));
    settled = 0;
    settle();
  }

  async function mutate<T>(op: () => Promise<ApiResult<T>>, keep: (data: T, had: readonly ConnectorView[]) => readonly ConnectorView[] = (_, had) => had): Promise<T | undefined> {
    const r = await op();
    settled = 0;
    if (r.kind === "ok") {
      rowSeq++;
      stored = keep(r.data, stored ?? []);
    }
    say("");
    await reload();
    if (r.kind === "ok") return r.data;
    say(describeFailure(r), true);
    return undefined;
  }

  const withNew = (one: ConnectorView, had: readonly ConnectorView[]): readonly ConnectorView[] => [...had.filter((c) => c.id !== one.id), one];

  async function send(save: Save): Promise<void> {
    const r = await updateConnector(api, save.id, save.patch);
    saves = saves.filter((s) => s !== save);
    if (r.kind === "ok") put(r.data);
    else settle();
    if (r.kind !== "ok") {
      isUnsaved = true;
      sayRefused(describeFailure(r));
    } else if (isUnsaved) changed();
    else if (isListLost) {
      told = "away";
      changed();
    } else say("");
    if (saves.length === 0 && isUnsaved) background(reload(), PLACE);
  }

  async function check(id: string): Promise<void> {
    if (checking.has(id)) return;
    checking.add(id);
    changed();
    const r = await checkConnector(api, id).finally(() => checking.delete(id));
    if (r.kind !== "ok") return say(describeFailure(r), true);
    put(r.data);
    const { name, status } = r.data;
    if (status === "ready") say(`${name} is working.`);
    else if (status === "needs_auth") say(`${name} needs you to sign in.`, true);
    else if (status === "connecting") say(`${name} is still connecting…`);
    else say(`${name} is not working.`, true);
  }

  async function signIn(id: string): Promise<void> {
    if (signing.has(id)) return;
    signing.add(id);
    const name = nameOf(id);
    try {
      const r = await startOAuth(api, id);
      if (r.kind === "rejected" && r.error === "already_authorized") return say(`Already signed in to ${name}.`);
      if (r.kind !== "ok") return say(describeFailure(r), true);
      const opened = await openLink(api, r.data);
      if (opened.kind !== "ok") return say(describeFailure(opened), true);
      say(`Finish signing in to ${name} in your browser, then come back here.`);
    } finally {
      signing.delete(id);
    }
  }

  return {
    list,
    find,
    catalog: () => entries,
    noCatalog: () => noEntries,
    addedFrom: (entry) => list()?.find((c) => c.origin?.id === entry),
    said: () => said,
    say,
    hush: () => { if (told !== "away" && said.text !== "") say(""); },
    isChecking: (id) => checking.has(id),
    watch(draw) {
      watchers.add(draw);
      return () => void watchers.delete(draw);
    },
    async refresh() {
      settled = 0;
      if ((await reload()) === "listed" && told !== "refused") say("");
    },
    async readCatalog() {
      if (entries !== undefined) return;
      const r = await listCatalog(api);
      if (r.kind === "ok") {
        entries = r.data;
        noEntries = "";
      } else noEntries = describeFailure(r, { not_found: "The list of apps is not available from this engine." });
      changed();
    },
    save(id, patch) {
      if (saves.length === 0) isUnsaved = false;
      const one = { id, patch };
      saves = [...saves, one];
      changed();
      const mine = queue.then(() => send(one));
      queue = mine.catch(() => undefined);
      background(mine, PLACE);
    },
    check,
    signIn,
    add: (body) => mutate(() => addConnector(api, body), withNew),
    addListed: (entry, values) => mutate(() => addFromCatalog(api, entry, values), withNew),
    async remove(id) {
      const gone = await mutate(async () => {
        const r = await deleteConnector(api, id);
        return r.kind === "ok" ? { kind: "ok" as const, data: id } : r;
      }, (_, had) => had.filter((c) => c.id !== id));
      return gone !== undefined;
    },
    async preview() {
      const r = await previewDesktopImport(api);
      if (r.kind === "ok") return r.data;
      if (r.kind === "not_found") return [];
      say(describeFailure(r), true);
      return undefined;
    },
    bring: (names) => mutate(() => confirmDesktopImport(api, names)),
    async visit(url) {
      const r = await openLink(api, url);
      if (r.kind !== "ok") say(describeFailure(r), true);
    },
    stop() {
      isStopped = true;
      watchers.clear();
      cancelSettle?.();
    },
  };
}
