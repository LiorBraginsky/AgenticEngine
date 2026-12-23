import type { ConversationAction, ConversationReply } from "@agentic/contracts";

export type FeedRole = "user" | "engine";

export interface FeedMessage {
  readonly key: string;
  readonly role: FeedRole;
  readonly text: string;
  readonly at: number;
  readonly forgotten: boolean;
  readonly live: boolean;
  readonly actions?: readonly ConversationAction[];
  readonly input?: "voice" | "text";
}

export type PageResult =
  | { kind: "ok"; data: ConversationReply }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

export type LoadPage = (before: string | undefined) => Promise<PageResult>;

export type FeedLoad =
  | { kind: "ok"; changed: boolean }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

export interface ConversationFeed {
  messages(): readonly FeedMessage[];
  loaded(): boolean;
  hasOlder(): boolean;
  loadLatest(): Promise<FeedLoad>;
  loadOlder(): Promise<FeedLoad>;
  reread(): Promise<FeedLoad>;
  storedIds(before?: number): ReadonlySet<string>;
  appendLive(role: FeedRole, text: string, storedBefore?: ReadonlySet<string>): void;
  trim(): boolean;
  clear(): void;
}

export interface FeedDeps {
  loadPage: LoadPage;
  now?: () => number;
  maxMessages?: number;
}

export const FORGOTTEN_MARKER = "[forgotten]";
export const MAX_FEED_MESSAGES = 300;
const MAX_REREAD_PAGES = 20;

interface Stored { id: string; role: FeedRole; text: string; at: number; forgotten: boolean; actions?: readonly ConversationAction[]; input?: "voice" | "text"; older?: boolean }
interface Live { key: string; role: FeedRole; text: string; at: number; known: ReadonlySet<string> }

function toStored(m: ConversationReply["messages"][number]): Stored {
  const forgotten = m.content === FORGOTTEN_MARKER;
  const actions = forgotten || m.actions === undefined || m.actions.length === 0 ? undefined : m.actions;
  const input = !forgotten && m.role === "user" ? m.input : undefined;
  return { id: m.id, role: m.role === "user" ? "user" : "engine", text: forgotten ? "" : m.content, at: m.created_at, forgotten, ...(actions ? { actions } : {}), ...(input ? { input } : {}) };
}

function sameShown(a: Stored, b: Stored): boolean {
  return a.text === b.text && a.forgotten === b.forgotten && a.input === b.input && JSON.stringify(a.actions ?? null) === JSON.stringify(b.actions ?? null);
}

export function createConversationFeed(deps: FeedDeps): ConversationFeed {
  const now = deps.now ?? Date.now;
  const max = deps.maxMessages ?? MAX_FEED_MESSAGES;
  let stored: Stored[] = [];
  let live: Live[] = [];
  let liveSeq = 0;
  const claimed = new Set<string>();
  let olderCursor: string | null = null;
  let anyLoaded = false;
  const cursorAfter = new Map<string, string | null>();
  let gen = 0;
  let latestRun: Promise<FeedLoad> | undefined;
  let latestAgain = false;
  let olderRun: Promise<FeedLoad> | undefined;

  function reconcile(): boolean {
    const before = live.length;
    live = live.filter((l) => {
      const hit = stored.find((s) => s.older !== true && !claimed.has(s.id) && !l.known.has(s.id) && !s.forgotten && s.role === l.role && s.text.trim() === l.text);
      if (hit === undefined) return true;
      claimed.add(hit.id);
      return false;
    });
    return live.length !== before;
  }

  function trim(): boolean {
    const room = max - live.length;
    if (stored.length <= room) return false;
    for (let i = 1; i < stored.length; i++) {
      const s = stored[i];
      if (s === undefined || stored.length - i > room || !cursorAfter.has(s.id)) continue;
      for (const gone of stored.slice(0, i)) cursorAfter.delete(gone.id);
      stored = stored.slice(i);
      olderCursor = cursorAfter.get(s.id) ?? null;
      return true;
    }
    return false;
  }

  function merge(page: Stored[], side: "older" | "newer"): boolean {
    const known = new Map(stored.map((s, i) => [s.id, i]));
    const changed = updateKnown(page, known);
    const fresh = page.filter((m) => !known.has(m.id));
    if (fresh.length === 0) return changed;
    if (!page.some((m) => known.has(m.id))) {
      stored = side === "older" ? [...fresh, ...stored] : [...stored, ...fresh];
      return true;
    }
    const out = [...stored];
    let head: Stored[] = [];
    let after: string | undefined;
    for (const m of page) {
      if (known.has(m.id)) {
        if (head.length > 0) { out.splice(out.findIndex((s) => s.id === m.id), 0, ...head); head = []; }
        after = m.id;
      } else if (after === undefined) {
        head.push(m);
      } else {
        const prev = after;
        out.splice(out.findIndex((s) => s.id === prev) + 1, 0, m);
        after = m.id;
      }
    }
    stored = out;
    return true;
  }

  function updateKnown(page: Stored[], known = new Map(stored.map((s, i) => [s.id, i]))): boolean {
    let changed = false;
    for (const m of page) {
      const i = known.get(m.id);
      const old = i === undefined ? undefined : stored[i];
      if (i !== undefined && old !== undefined && !sameShown(old, m)) { stored[i] = { ...m, ...(old.older === true ? { older: true } : {}) }; changed = true; }
    }
    return changed;
  }

  async function reread(): Promise<FeedLoad> {
    const first = await loadLatest();
    if (first.kind !== "ok") return first;
    let changed = first.changed;
    const g = gen;
    let cursor: string | undefined;
    for (let n = 0; n < MAX_REREAD_PAGES; n++) {
      const oldest = stored[0];
      if (oldest === undefined) break;
      const r = await deps.loadPage(cursor);
      if (g !== gen) return { kind: "ok", changed };
      if (r.kind !== "ok") return r;
      changed = updateKnown(r.data.messages.map(toStored)) || changed;
      if (r.data.next_before === null || r.data.messages.some((m) => m.id === oldest.id)) break;
      cursor = r.data.next_before;
    }
    return { kind: "ok", changed };
  }

  async function latestOnce(): Promise<FeedLoad> {
    const g = gen;
    const r = await deps.loadPage(undefined);
    if (g !== gen) return { kind: "ok", changed: false };
    if (r.kind !== "ok") return r;
    const page = r.data.messages.map(toStored).reverse();
    const oldest = page[0];
    let changed: boolean;
    if (!anyLoaded || stored.length === 0 || page.length === 0 || !page.some((m) => stored.some((s) => s.id === m.id))) {
      changed = !anyLoaded || stored.length !== page.length || page.some((m, i) => {
        const s = stored[i];
        return s === undefined || s.id !== m.id || !sameShown(s, m);
      });
      if (stored.length > 0 && changed) gen++;
      stored = page;
      cursorAfter.clear();
      olderCursor = r.data.next_before;
    } else {
      changed = merge(page, "newer");
    }
    if (oldest !== undefined) cursorAfter.set(oldest.id, r.data.next_before);
    anyLoaded = true;
    changed = reconcile() || changed;
    return { kind: "ok", changed };
  }

  function loadLatest(): Promise<FeedLoad> {
    if (latestRun !== undefined) { latestAgain = true; return latestRun; }
    latestRun = (async () => {
      let changed = false;
      try {
        for (;;) {
          latestAgain = false;
          const r = await latestOnce();
          if (r.kind !== "ok") return r;
          changed = changed || r.changed;
          if (!latestAgain) return { kind: "ok", changed } as const;
        }
      } finally {
        latestRun = undefined;
      }
    })();
    return latestRun;
  }

  function loadOlder(): Promise<FeedLoad> {
    if (olderRun !== undefined) return olderRun;
    const cursor = olderCursor;
    if (!anyLoaded || cursor === null) return Promise.resolve({ kind: "ok", changed: false });
    olderRun = (async () => {
      try {
        const g = gen;
        const r = await deps.loadPage(cursor);
        if (g !== gen || olderCursor !== cursor) return { kind: "ok", changed: false } as const;
        if (r.kind !== "ok") return r;
        const page = r.data.messages.map((m) => ({ ...toStored(m), older: true })).reverse();
        const oldest = page[0];
        const changed = merge(page, "older");
        if (oldest !== undefined) cursorAfter.set(oldest.id, r.data.next_before);
        olderCursor = r.data.next_before;
        return { kind: "ok", changed: reconcile() || changed } as const;
      } finally {
        olderRun = undefined;
      }
    })();
    return olderRun;
  }

  const storedIds = (before = Infinity): ReadonlySet<string> => new Set(stored.filter((s) => s.at < before).map((s) => s.id));

  function appendLive(role: FeedRole, text: string, storedBefore = storedIds()): void {
    const t = text.trim();
    if (t === "") return;
    live.push({ key: `live-${++liveSeq}`, role, text: t, at: now(), known: storedBefore });
    reconcile();
    trim();
  }

  function messages(): readonly FeedMessage[] {
    const out: FeedMessage[] = stored.map((s) => ({ key: s.id, role: s.role, text: s.text, at: s.at, forgotten: s.forgotten, live: false, ...(s.actions ? { actions: s.actions } : {}), ...(s.input ? { input: s.input } : {}) }));
    for (const l of live) {
      let i = out.length;
      while (i > 0 && (out[i - 1]?.at ?? 0) > l.at) i--;
      out.splice(i, 0, { key: l.key, role: l.role, text: l.text, at: l.at, forgotten: false, live: true });
    }
    return out;
  }

  function clear(): void {
    gen++;
    stored = [];
    live = [];
    olderCursor = null;
    anyLoaded = false;
    cursorAfter.clear();
    claimed.clear();
  }

  return {
    messages,
    loaded: () => anyLoaded,
    hasOlder: () => anyLoaded && olderCursor !== null,
    loadLatest,
    reread,
    loadOlder,
    storedIds,
    appendLive,
    trim,
    clear,
  };
}
