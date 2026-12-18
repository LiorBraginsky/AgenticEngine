/**
 * Draws a ConversationFeed into a scrolling element (the palette chat, Memory History): one row
 * per message with its time (and date when not today), the latest at the bottom. Scrolling to the
 * top loads the next older page and keeps what the user was reading in place.
 *
 * Row: .feed-row.feed-<role> > .turn.turn-<role> (the text only) + .feed-time.
 * A forgotten message: .feed-forgotten placeholder instead of .turn. textContent only.
 */
import type { ConversationFeed, FeedLoad, FeedMessage } from "./feed.js";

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
}

export interface FeedView {
  /**
   * Redraw. "bottom": show the latest. "keep": the scroll offset stays (rows added below do not
   * move what is read). "prepend": rows were added above, the rows on screen stay where they are.
   */
  render(scroll: "bottom" | "keep" | "prepend"): void;
  /** Load the newest page; redraw only when something changed (latest stays in view when it was). */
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

export function messageRow(m: FeedMessage, now: number, locale?: string | readonly string[]): HTMLElement {
  const row = div(`feed-row feed-${m.role}`);
  row.dataset.key = m.key;
  if (m.forgotten) row.appendChild(div("feed-forgotten", "Forgotten message"));
  else row.appendChild(div(`turn turn-${m.role}`, m.text));
  const time = div("feed-time", formatWhen(m.at, now, locale));
  time.title = new Date(m.at).toLocaleString(locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)]);
  row.appendChild(time);
  return row;
}

export function attachFeedView(opts: FeedViewOptions): FeedView {
  const { scroller, feed } = opts;
  const now = opts.now ?? Date.now;
  let loadingOlder = false;
  let disposed = false;

  const atBottom = (): boolean => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX;

  function draw(): void {
    const t = now();
    const nodes: Node[] = [];
    const msgs = feed.messages();
    if (loadingOlder) nodes.push(div("feed-older", "Loading earlier messages…"));
    else if (feed.loaded() && !feed.hasOlder() && msgs.length > 0) nodes.push(div("feed-older feed-start", "Start of the conversation"));
    if (msgs.length === 0) {
      const e = opts.empty?.();
      if (e !== undefined) nodes.push(e);
    }
    for (const m of msgs) nodes.push(messageRow(m, t, opts.locale));
    nodes.push(...(opts.tail?.() ?? []));
    scroller.replaceChildren(...nodes);
  }

  function render(scroll: "bottom" | "keep" | "prepend"): void {
    if (disposed) return;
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
    if (scroller.clientHeight > 0 && scroller.scrollHeight <= scroller.clientHeight && feed.hasOlder()) void older();
  }

  async function older(): Promise<void> {
    if (loadingOlder || !feed.hasOlder()) return;
    loadingOlder = true;
    render("prepend");
    try {
      await feed.loadOlder();
    } finally {
      loadingOlder = false;
      render("prepend");
    }
  }

  async function refresh(): Promise<FeedLoad> {
    const r = await feed.loadLatest();
    if (r.kind === "ok" && r.changed) render(atBottom() ? "bottom" : "keep");
    return r;
  }

  const onScroll = (): void => {
    if (scroller.scrollTop <= TOP_SLACK_PX) void older();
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
