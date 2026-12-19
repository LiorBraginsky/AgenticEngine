/**
 * Draws a ConversationFeed into a scrolling element (the palette chat, Memory History): one row
 * per message with its time (and date when not today), the latest at the bottom. Scrolling to the
 * top loads the next older page and keeps what the user was reading in place.
 *
 * Row: .feed-row.feed-<role> > .feed-sr (who, for screen readers) + .turn.turn-<role> (the text
 * only) + .feed-time. A forgotten message: .feed-forgotten placeholder instead of .turn; a run of
 * consecutive forgotten messages is ONE quiet row (.feed-forgotten-run, "N forgotten messages",
 * the time of the first; data-keys lists every message in it). With `rowActions`, the time and
 * the row's controls share a .feed-meta line.
 * An Engine reply with memory actions gets one quiet line under its text (action-line.ts,
 * .feed-acts): a button that opens the list of facts. The line, its open list's controls and the
 * row's controls (`rowActions`) are one tab stop (the arrow keys move between them).
 * An older page that failed to load: a quiet .feed-retry row at the top, no automatic retry.
 * Markers (feed-markers.ts): a quiet .feed-marker row "<text> <time>" among the messages.
 * A spoken user message has a quiet mic glyph beside its time (.feed-spoken, labelled "Spoken").
 * textContent only.
 */
import { MAX_FEED_MESSAGES, type ConversationFeed, type FeedLoad, type FeedMessage } from "./feed.js";
import { interleave, type FeedMarker, type FeedMarkers } from "./feed-markers.js";
import { createActionLines, type ActionLineDeps } from "./action-line.js";
import { icon } from "../ui/ds.js";

export interface FeedViewOptions {
  /** The element that scrolls; the view owns its children. */
  scroller: HTMLElement;
  feed: ConversationFeed;
  /** Rows after the messages (thinking, a note, an error). */
  tail?: () => readonly Node[];
  /** Shown instead of the messages when there are none. */
  empty?: () => Node | undefined;
  now?: () => number;
  /** BCP 47 locale(s); the user's own when left out. */
  locale?: string | readonly string[];
  /** False while the owner shows something else in the scroller (a state message): no drawing. */
  canDraw?: () => boolean;
  /** Label rows at points in time; refreshed with the latest page. */
  markers?: FeedMarkers;
  /** Controls for one message, put beside its time (.feed-meta); none when left out or undefined. */
  rowActions?: (m: FeedMessage) => HTMLElement | undefined;
  /** The feed's cap (MAX_FEED_MESSAGES when left out): no automatic older load past it. */
  maxMessages?: number;
  /** What the memory-action line under a reply can do (Undo a remember, open a fact); text only when left out. */
  memoryActions?: ActionLineDeps;
}

export interface FeedView {
  /**
   * Redraw. "bottom": show the latest. "keep": the scroll offset stays (rows added below do not
   * move what is read). "prepend": rows were added above, the rows on screen stay where they are.
   */
  render(scroll: "bottom" | "keep" | "prepend"): void;
  /**
   * Load the newest page; redraw only when something changed (latest stays in view when it was).
   * Rows beyond the cap are dropped only while the latest is in view, never above the reader.
   * `reread`: read every loaded page again too (a message forgotten elsewhere shows as forgotten).
   */
  refresh(opts?: { reread?: boolean }): Promise<FeedLoad>;
  /** Stop listening to the scroller. */
  dispose(): void;
}

/** Pixels from the top that count as "at the top" (load older). */
export const TOP_SLACK_PX = 48;
const BOTTOM_SLACK_PX = 24;

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "2:05 PM" or "14:05" today; "12 Dec, 14:05" this year; with the year before that. In the given locale. */
export function formatWhen(at: number, now: number, locale?: string | readonly string[]): string {
  const d = new Date(at);
  const n = new Date(now);
  const loc = locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)];
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  if (sameDay(d, n)) return d.toLocaleTimeString(loc, time);
  const date: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", ...(d.getFullYear() === n.getFullYear() ? {} : { year: "numeric" }) };
  return `${d.toLocaleDateString(loc, date)}, ${d.toLocaleTimeString(loc, time)}`;
}

function div(cls: string, text?: string): HTMLDivElement {
  const e = document.createElement("div");
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export const OLDER_FAILED = "Couldn't load earlier messages.";

export function messageRow(m: FeedMessage, now: number, locale?: string | readonly string[], actions?: HTMLElement, line?: HTMLElement): HTMLElement {
  const row = div(`feed-row feed-${m.role}`);
  row.dataset.key = m.key;
  const who = document.createElement("span");
  who.className = "feed-sr";
  who.textContent = m.role === "user" ? "You" : "Engine";
  row.appendChild(who);
  if (m.forgotten) row.appendChild(div("feed-forgotten", "Forgotten message"));
  else row.appendChild(div(`turn turn-${m.role}`, m.text));
  if (line !== undefined && !m.forgotten) {
    row.appendChild(line);
    oneTabStop(row, line, actions);
  }
  const time = div("feed-time", formatWhen(m.at, now, locale));
  time.title = new Date(m.at).toLocaleString(locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)]);
  if (m.role === "user" && m.input === "voice" && !m.forgotten) time.prepend(spokenMark());
  if (actions === undefined) row.appendChild(time);
  else row.appendChild(div("feed-meta")).append(time, actions);
  return row;
}

/** The quiet mark of a spoken message: a mic glyph with its accessible name. */
function spokenMark(): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "feed-spoken";
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", "Spoken");
  mark.title = "Spoken";
  mark.appendChild(icon("mic", 11));
  return mark;
}

/**
 * The line's button, the controls of its open list (open a fact, Undo) and the row's Forget
 * controls are one tab stop: Tab reaches the line, the arrow keys move along them (taking the
 * place of the controls' own arrow keys). The stops are read when a key is pressed, so a list
 * that opened or an Undo that became busy is followed.
 */
function oneTabStop(row: HTMLElement, line: HTMLElement, actions: HTMLElement | undefined): void {
  // A line that names no fact has no button: the row's controls keep their own tab stops.
  if (line.querySelector(".feed-acts-toggle") === null) return;
  const forget = actions === undefined ? [] : [...actions.querySelectorAll<HTMLElement>(".msg-forget, .msg-forget-day")];
  for (const f of forget) f.tabIndex = -1;
  row.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    const stops = [...line.querySelectorAll<HTMLElement>(".feed-acts-toggle, .feed-act-fact, .feed-act-link, .feed-act-undo"), ...forget]
      .filter((b) => !b.hasAttribute("disabled"));
    const at = stops.indexOf(e.target as HTMLElement);
    if (at < 0 || stops.length < 2) return;
    e.preventDefault();
    e.stopPropagation();
    stops[(at + step + stops.length) % stops.length]!.focus();
  }, true);
}

/** One quiet row for a run of consecutive forgotten messages (two or more). */
function forgottenRunRow(run: readonly FeedMessage[], now: number, locale?: string | readonly string[]): HTMLElement {
  const first = run[0]!;
  const row = div("feed-row feed-forgotten-run");
  row.dataset.key = first.key;
  row.dataset.keys = run.map((m) => m.key).join(" ");
  row.appendChild(div("feed-forgotten", `${run.length} forgotten messages`));
  const time = div("feed-time", formatWhen(first.at, now, locale));
  time.title = new Date(first.at).toLocaleString(locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)]);
  row.appendChild(time);
  return row;
}

export function markerRow(mk: FeedMarker, now: number, locale?: string | readonly string[]): HTMLElement {
  const row = div("feed-marker", `${mk.text} ${formatWhen(mk.at, now, locale)}`);
  row.dataset.key = mk.key;
  row.setAttribute("role", "note");
  return row;
}

export function attachFeedView(opts: FeedViewOptions): FeedView {
  const { scroller, feed } = opts;
  const now = opts.now ?? Date.now;
  const maxMessages = opts.maxMessages ?? MAX_FEED_MESSAGES;
  let loadingOlder = false;
  // The last older load failed: no more automatic loads until a scroll to the top or Retry.
  let olderFailed = false;
  // A scroll retries a failed load only after the reader left the top and came back (setting
  // scrollTop on a redraw fires scroll events too, which must not loop).
  let leftTop = false;
  let disposed = false;
  // Messages the last older load added: one page. Fill stops where one more would pass the cap.
  let lastPage = 0;
  const canDraw = opts.canDraw ?? ((): boolean => true);
  // The memory-action lines keep which are open and which Undo ran across redraws.
  const lines = createActionLines(opts.memoryActions ?? {}, (key, focus) => {
    const rowOf = (): HTMLElement | undefined => [...scroller.querySelectorAll<HTMLElement>(".feed-row")].find((r) => r.dataset.key === key);
    // Moved only from inside that line, or from nowhere (the redraw dropped it): a focus the user put elsewhere stays.
    const el = document.activeElement;
    const movable = el === null || el === document.body || (rowOf()?.querySelector(".feed-acts")?.contains(el) ?? false);
    render("keep");
    if (focus === undefined || !movable) return;
    const row = rowOf();
    row?.querySelector<HTMLElement>(`.${focus}`)?.focus({ preventScroll: true });
    // An opened list shows whole when it fits (the reply may sit at the bottom).
    row?.querySelector<HTMLElement>(".feed-acts-list")?.scrollIntoView?.({ block: "nearest" });
  });

  const atBottom = (): boolean => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX;

  function draw(): void {
    const t = now();
    const nodes: Node[] = [];
    const msgs = feed.messages();
    if (loadingOlder) nodes.push(div("feed-older", "Loading earlier messages…"));
    else if (olderFailed) nodes.push(retryRow());
    else if (feed.loaded() && !feed.hasOlder() && msgs.length > 0) nodes.push(div("feed-older feed-start", "Start of the conversation"));
    if (msgs.length === 0) {
      const e = opts.empty?.();
      if (e !== undefined) nodes.push(e);
    }
    const items = interleave(msgs, opts.markers?.list() ?? [], feed.loaded() && !feed.hasOlder());
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      if ("marker" in it) { nodes.push(markerRow(it.marker, t, opts.locale)); continue; }
      const m = it.message;
      // A run of forgotten messages is one row; a marker between two of them ends the run.
      const run: FeedMessage[] = [m];
      for (let n = items[i + run.length]; m.forgotten && n !== undefined && !("marker" in n) && n.message.forgotten; n = items[i + run.length]) run.push(n.message);
      if (run.length > 1) { nodes.push(forgottenRunRow(run, t, opts.locale)); i += run.length - 1; continue; }
      const line = m.live || m.forgotten || m.role !== "engine" ? undefined : lines.build(m.key, m.actions);
      nodes.push(messageRow(m, t, opts.locale, opts.rowActions?.(m), line));
    }
    nodes.push(...(opts.tail?.() ?? []));
    scroller.replaceChildren(...nodes);
  }

  function retryRow(): HTMLElement {
    const row = div("feed-older feed-retry", `${OLDER_FAILED} `);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "feed-retry-btn";
    btn.textContent = "Retry";
    btn.addEventListener("click", () => void older(true));
    row.appendChild(btn);
    return row;
  }

  function render(scroll: "bottom" | "keep" | "prepend"): void {
    if (disposed || !canDraw()) return;
    const top = scroller.scrollTop;
    const fromBottom = scroller.scrollHeight - top;
    const focused = focusedControl();
    draw();
    if (scroll === "bottom") scroller.scrollTop = scroller.scrollHeight;
    else if (scroll === "prepend") scroller.scrollTop = scroller.scrollHeight - fromBottom;
    else scroller.scrollTop = top;
    focused?.();
    fill();
  }

  /** A row control that has the focus: how to focus its redrawn copy (a redraw replaces every row). */
  function focusedControl(): (() => void) | undefined {
    const el = document.activeElement;
    const key = el instanceof HTMLElement && el !== scroller && scroller.contains(el) ? el.closest<HTMLElement>(".feed-row")?.dataset.key : undefined;
    if (key === undefined || !(el instanceof HTMLElement) || el.className === "") return undefined;
    const cls = `.${el.className.trim().split(/\s+/).join(".")}`;
    return () => [...scroller.querySelectorAll<HTMLElement>(".feed-row")].find((r) => r.dataset.key === key)?.querySelector<HTMLElement>(cls)?.focus({ preventScroll: true });
  }

  /**
   * Too few rows to scroll: there is no top to reach, so load older now. Never past the cap: a long
   * forgotten stretch is one row, so the rows may never fill the view (collapsed messages count).
   * It stops where one more page would pass the cap, so it never reloads a page trim() dropped.
   */
  function fill(): void {
    if (feed.messages().length + lastPage > maxMessages || feed.messages().length >= maxMessages) return;
    if (!olderFailed && scroller.clientHeight > 0 && scroller.scrollHeight <= scroller.clientHeight && feed.hasOlder()) void older(false);
  }

  /** `retry`: the user asked (scroll to the top, Retry), so a failed load is tried again. */
  async function older(retry: boolean): Promise<void> {
    if (loadingOlder || !feed.hasOlder() || (olderFailed && !retry)) return;
    olderFailed = false;
    loadingOlder = true;
    render("prepend");
    const before = feed.messages().length;
    try {
      const r = await feed.loadOlder();
      if (r.kind === "ok") lastPage = Math.max(0, feed.messages().length - before);
      olderFailed = r.kind !== "ok";
    } catch {
      olderFailed = true;
    } finally {
      if (olderFailed) leftTop = false;
      loadingOlder = false;
      render("prepend");
    }
  }

  async function refresh(o: { reread?: boolean } = {}): Promise<FeedLoad> {
    // The markers never hold up the messages: their own redraw comes when they arrive, changed.
    void opts.markers?.refresh().then(
      (marked) => { if (marked && feed.loaded()) render(atBottom() ? "bottom" : "keep"); },
      () => {/* a failed read keeps the last markers */},
    );
    const r = await (o.reread === true ? feed.reread() : feed.loadLatest());
    if (r.kind !== "ok") return r;
    const bottom = atBottom();
    const trimmed = bottom && feed.trim();
    if (r.changed || trimmed) render(bottom ? "bottom" : "keep");
    return r;
  }

  const onScroll = (): void => {
    if (scroller.scrollTop > TOP_SLACK_PX) { leftTop = true; return; }
    if (!olderFailed || leftTop) void older(true);
  };
  scroller.addEventListener("scroll", onScroll);

  return {
    render,
    refresh,
    dispose(): void {
      disposed = true;
      scroller.removeEventListener("scroll", onScroll);
    },
  };
}
