/**
 * Draws a ConversationFeed into a scrolling element (the palette chat, Memory History): one row
 * per message with its time (and date when not today), the latest at the bottom. Scrolling to the
 * top loads the next older page and keeps what the user was reading in place.
 *
 * Row: .feed-row.feed-<role> > .feed-sr (who, for screen readers) + .turn.turn-<role> (the text
 * only) + .feed-time. A forgotten message: .feed-forgotten placeholder instead of .turn.
 * An older page that failed to load: a quiet .feed-retry row at the top, no automatic retry.
 * Markers (feed-markers.ts): a quiet .feed-marker row "<text> <time>" among the messages.
 * textContent only.
 */
import type { ConversationFeed, FeedLoad, FeedMessage } from "./feed.js";
import { interleave, type FeedMarker, type FeedMarkers } from "./feed-markers.js";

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
   */
  refresh(): Promise<FeedLoad>;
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

export function messageRow(m: FeedMessage, now: number, locale?: string | readonly string[]): HTMLElement {
  const row = div(`feed-row feed-${m.role}`);
  row.dataset.key = m.key;
  const who = document.createElement("span");
  who.className = "feed-sr";
  who.textContent = m.role === "user" ? "You" : "Engine";
  row.appendChild(who);
  if (m.forgotten) row.appendChild(div("feed-forgotten", "Forgotten message"));
  else row.appendChild(div(`turn turn-${m.role}`, m.text));
  const time = div("feed-time", formatWhen(m.at, now, locale));
  time.title = new Date(m.at).toLocaleString(locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)]);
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
  let loadingOlder = false;
  // The last older load failed: no more automatic loads until a scroll to the top or Retry.
  let olderFailed = false;
  // A scroll retries a failed load only after the reader left the top and came back (setting
  // scrollTop on a redraw fires scroll events too, which must not loop).
  let leftTop = false;
  let disposed = false;
  const canDraw = opts.canDraw ?? ((): boolean => true);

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
    for (const it of interleave(msgs, opts.markers?.list() ?? [], feed.loaded() && !feed.hasOlder())) {
      nodes.push("marker" in it ? markerRow(it.marker, t, opts.locale) : messageRow(it.message, t, opts.locale));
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
    draw();
    if (scroll === "bottom") scroller.scrollTop = scroller.scrollHeight;
    else if (scroll === "prepend") scroller.scrollTop = scroller.scrollHeight - fromBottom;
    else scroller.scrollTop = top;
    fill();
  }

  /** Too few messages to scroll: there is no top to reach, so load older now. */
  function fill(): void {
    if (!olderFailed && scroller.clientHeight > 0 && scroller.scrollHeight <= scroller.clientHeight && feed.hasOlder()) void older(false);
  }

  /** `retry`: the user asked (scroll to the top, Retry), so a failed load is tried again. */
  async function older(retry: boolean): Promise<void> {
    if (loadingOlder || !feed.hasOlder() || (olderFailed && !retry)) return;
    olderFailed = false;
    loadingOlder = true;
    render("prepend");
    try {
      const r = await feed.loadOlder();
      olderFailed = r.kind !== "ok";
    } catch {
      olderFailed = true;
    } finally {
      if (olderFailed) leftTop = false;
      loadingOlder = false;
      render("prepend");
    }
  }

  async function refresh(): Promise<FeedLoad> {
    // The markers never hold up the messages: their own redraw comes when they arrive, changed.
    void opts.markers?.refresh().then(
      (marked) => { if (marked && feed.loaded()) render(atBottom() ? "bottom" : "keep"); },
      () => {/* a failed read keeps the last markers */},
    );
    const r = await feed.loadLatest();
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
