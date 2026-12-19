/**
 * The one conversation as the overlay shows it (palette chat, Memory History): pages of
 * GET /memory/conversation kept in chronological order, plus live turns not stored yet.
 *
 * - loadLatest(): the newest page. It joins what is loaded when the two overlap (by message id);
 *   with a gap between them it replaces it. Calls while one runs coalesce into one more run.
 * - loadOlder(): the page before the oldest loaded message; one at a time; nothing at the end.
 * - reread(): loadLatest, then every loaded page again, so a message forgotten above the newest
 *   page shows as forgotten. Adds nothing older.
 * - appendLive(): a turn on screen now (prompt, answer). It remembers which stored messages were
 *   loaded when it was shown. A live row gives way to a stored message that was not loaded then,
 *   came with a newer page (not an older one), has the same role and the same text. Each stored
 *   message stands for at most one live row, for good. A live row with no stored copy (a failed
 *   turn) stays. No time window.
 * - Order is the daemon's: each page keeps its own order; an older page goes in front, a newer
 *   one after. Timestamps never re-sort stored messages (a turn's two messages share a ms).
 * - trim(): at most `maxMessages` rows, the oldest dropped at a page boundary so they load
 *   again. Loads never trim on their own: the view trims only while the latest is in view.
 *
 * DOM-free. Message text is the user's data: kept in memory only, never logged.
 */
import type { ConversationAction, ConversationReply } from "@agentic/contracts";

export type FeedRole = "user" | "engine";

export interface FeedMessage {
  /** The stored message id, or "live-N" for a live row. */
  readonly key: string;
  readonly role: FeedRole;
  readonly text: string;
  /** Epoch ms: stored created_at, or when the live row was shown. */
  readonly at: number;
  /** The user made Engine forget this message: its text is gone. */
  readonly forgotten: boolean;
  readonly live: boolean;
  /** An Engine reply's memory actions as the daemon recorded them (never from its words); none on a live row. */
  readonly actions?: readonly ConversationAction[];
  /** A user message's way in: spoken ("voice") or typed ("text"); absent when not known or live. */
  readonly input?: "voice" | "text";
}

export type PageResult =
  | { kind: "ok"; data: ConversationReply }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

/** One page, older than `before` when given (the daemon's opaque cursor). */
export type LoadPage = (before: string | undefined) => Promise<PageResult>;

export type FeedLoad =
  | { kind: "ok"; changed: boolean }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

export interface ConversationFeed {
  /** Oldest first. */
  messages(): readonly FeedMessage[];
  /** A page was loaded at least once (an empty conversation counts). */
  loaded(): boolean;
  hasOlder(): boolean;
  loadLatest(): Promise<FeedLoad>;
  loadOlder(): Promise<FeedLoad>;
  /** loadLatest, then read every loaded page again: shows a change anywhere in what is loaded. */
  reread(): Promise<FeedLoad>;
  appendLive(role: FeedRole, text: string): void;
  /** Drop the oldest rows beyond the cap; true when any went. Call only when the latest is in view. */
  trim(): boolean;
  /** Forget everything shown; loads in flight are dropped. */
  clear(): void;
}

export interface FeedDeps {
  loadPage: LoadPage;
  now?: () => number;
  maxMessages?: number;
}

/** The daemon's redaction marker for a forgotten message (memory schema). */
export const FORGOTTEN_MARKER = "[forgotten]";
export const MAX_FEED_MESSAGES = 300;
/** Enough pages to cover MAX_FEED_MESSAGES at the daemon's smallest page; a bound, not a target. */
const MAX_REREAD_PAGES = 20;

interface Stored { id: string; role: FeedRole; text: string; at: number; forgotten: boolean; actions?: readonly ConversationAction[]; input?: "voice" | "text"; older?: boolean }
/** `known`: the stored ids loaded when the row was shown; none of them can be its stored copy. */
interface Live { key: string; role: FeedRole; text: string; at: number; known: ReadonlySet<string> }

function toStored(m: ConversationReply["messages"][number]): Stored {
  const forgotten = m.content === FORGOTTEN_MARKER;
  const actions = forgotten || m.actions === undefined || m.actions.length === 0 ? undefined : m.actions;
  const input = !forgotten && m.role === "user" ? m.input : undefined;
  return { id: m.id, role: m.role === "user" ? "user" : "engine", text: forgotten ? "" : m.content, at: m.created_at, forgotten, ...(actions ? { actions } : {}), ...(input ? { input } : {}) };
}

/** The same text, forgotten state and memory actions (what a row shows). */
function sameShown(a: Stored, b: Stored): boolean {
  return a.text === b.text && a.forgotten === b.forgotten && a.input === b.input && JSON.stringify(a.actions ?? null) === JSON.stringify(b.actions ?? null);
}

export function createConversationFeed(deps: FeedDeps): ConversationFeed {
  const now = deps.now ?? Date.now;
  const max = deps.maxMessages ?? MAX_FEED_MESSAGES;
  let stored: Stored[] = [];
  let live: Live[] = [];
  let liveSeq = 0;
  // Stored ids that took a live row's place: they never take another one.
  const claimed = new Set<string>();
  let olderCursor: string | null = null;
  let anyLoaded = false;
  // Cursor for "older than this message", for each page's oldest message (trim points).
  const cursorAfter = new Map<string, string | null>();
  let gen = 0;
  let latestRun: Promise<FeedLoad> | undefined;
  let latestAgain = false;
  let olderRun: Promise<FeedLoad> | undefined;

  /** Drop live rows the stored messages now hold. Returns true when one was dropped. */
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

  /** Keep at most `max` rows: drop the oldest stored ones down to a page boundary. */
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

  /**
   * Put a page (chronological, the daemon's order) into `stored`; true when anything changed.
   * A message not loaded yet goes right after the page message before it; one before every
   * loaded message of the page goes in front of the first of them. A page with none loaded goes
   * in front (an older page) or after (a newer page). Timestamps are never compared.
   */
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
    let after: string | undefined; // the id of the page message placed last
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

  /** Take the page's text and forgotten state for messages already loaded; true when any changed. */
  function updateKnown(page: Stored[], known = new Map(stored.map((s, i) => [s.id, i]))): boolean {
    let changed = false;
    for (const m of page) {
      const i = known.get(m.id);
      const old = i === undefined ? undefined : stored[i];
      if (i !== undefined && old !== undefined && !sameShown(old, m)) { stored[i] = { ...m, ...(old.older === true ? { older: true } : {}) }; changed = true; }
    }
    return changed;
  }

  /** The newest page, then every loaded page again from the top (a message above it was forgotten). */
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
      // First load, or a gap between this page and what is loaded: start over from this page.
      changed = !anyLoaded || stored.length !== page.length || page.some((m, i) => {
        const s = stored[i];
        return s === undefined || s.id !== m.id || !sameShown(s, m);
      });
      if (stored.length > 0 && changed) gen++; // an older page in flight belongs to the old list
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

  function appendLive(role: FeedRole, text: string): void {
    const t = text.trim();
    if (t === "") return;
    live.push({ key: `live-${++liveSeq}`, role, text: t, at: now(), known: new Set(stored.map((s) => s.id)) });
    trim(); // a live row is shown with the latest in view
  }

  function messages(): readonly FeedMessage[] {
    const out: FeedMessage[] = stored.map((s) => ({ key: s.id, role: s.role, text: s.text, at: s.at, forgotten: s.forgotten, live: false, ...(s.actions ? { actions: s.actions } : {}), ...(s.input ? { input: s.input } : {}) }));
    // A live row goes after every stored message of its time or earlier.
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
    appendLive,
    trim,
    clear,
  };
}
