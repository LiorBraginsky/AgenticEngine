import { MAX_FEED_MESSAGES, type ConversationFeed, type FeedLoad, type FeedMessage } from "./feed.js";
import { interleave, isNews, placesOf, type FeedMarker, type FeedMarkers, type FeedTask } from "./feed-markers.js";
import { createActionLines, type ActionLineDeps } from "./action-line.js";
import { button, freeText, icon } from "../ui/ds.js";
import { fileWords } from "../tasks/words.js";
import { background } from "../lifecycle/background.js";

export interface FeedViewOptions {
  scroller: HTMLElement;
  feed: ConversationFeed;
  tail?: () => readonly Node[];
  empty?: () => Node | undefined;
  now?: () => number;
  locale?: string | readonly string[];
  canDraw?: () => boolean;
  markers?: FeedMarkers;
  maxMessages?: number;
  memoryActions?: ActionLineDeps;
}

export interface FeedView {
  render(scroll: "bottom" | "keep" | "prepend"): void;
  refresh(opts?: { reread?: boolean }): Promise<FeedLoad>;
  refreshMarkers(): void;
  markersInView(): string[];
  dispose(): void;
}

export const TOP_SLACK_PX = 48;
const BOTTOM_SLACK_PX = 24;

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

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

export function messageRow(m: FeedMessage, now: number, locale?: string | readonly string[], line?: HTMLElement): HTMLElement {
  const row = div(`feed-row feed-${m.role}`);
  row.dataset.key = m.key;
  const who = document.createElement("span");
  who.className = "feed-sr";
  who.textContent = m.role === "user" ? "You" : "Engine";
  row.appendChild(who);
  if (m.forgotten) row.appendChild(div("feed-forgotten", "Forgotten message"));
  else row.appendChild(freeText(div(`turn turn-${m.role}`, m.text)));
  if (line !== undefined && !m.forgotten) {
    row.appendChild(line);
    oneTabStop(row, line);
  }
  const time = div("feed-time", formatWhen(m.at, now, locale));
  time.title = new Date(m.at).toLocaleString(locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)]);
  if (m.role === "user" && m.input === "voice" && !m.forgotten) time.prepend(spokenMark());
  row.appendChild(time);
  return row;
}

function spokenMark(): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "feed-spoken";
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", "Spoken");
  mark.title = "Spoken";
  mark.appendChild(icon("mic", 11));
  return mark;
}

function oneTabStop(row: HTMLElement, line: HTMLElement): void {
  if (line.querySelector(".feed-acts-toggle") === null) return;
  row.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    const stops = [...line.querySelectorAll<HTMLElement>(".feed-acts-toggle, .feed-act-fact, .feed-act-link, .feed-act-undo")]
      .filter((b) => !b.hasAttribute("disabled"));
    const at = stops.indexOf(e.target as HTMLElement);
    if (at < 0 || stops.length < 2) return;
    e.preventDefault();
    e.stopPropagation();
    stops[(at + step + stops.length) % stops.length]!.focus();
  }, true);
}

function forgottenRunRow(run: readonly FeedMessage[], now: number, locale?: string | readonly string[]): HTMLElement {
  const first = run[0]!;
  const row = div("feed-row feed-forgotten-run");
  row.dataset.key = first.key;
  row.appendChild(div("feed-forgotten", `${run.length} forgotten messages`));
  const time = div("feed-time", formatWhen(first.at, now, locale));
  time.title = new Date(first.at).toLocaleString(locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)]);
  row.appendChild(time);
  return row;
}

function fileButton(title: string, file: NonNullable<FeedTask["file"]>): HTMLButtonElement {
  const words = fileWords(file.opens);
  const open = button(words, { onClick: () => {
    open.disabled = true;
    background(file.open().then((ok) => {
      open.disabled = false;
      open.textContent = ok ? words : "Couldn’t open";
    }), "conversation/feed-view");
  } });
  open.classList.add("feed-task-file");
  open.title = file.name;
  open.setAttribute("aria-label", `${words}: ${title}`);
  return open;
}

function taskRow(mk: FeedMarker, task: FeedTask, when: string): HTMLElement {
  const row = div(`feed-row feed-task${isNews(task.status) ? " feed-news" : ""}`);
  row.dataset.key = mk.key;
  row.dataset["status"] = task.look ?? task.status;
  const dot = div("feed-task-dot");
  dot.setAttribute("aria-hidden", "true");
  const words = div("feed-task-words");
  words.append(freeText(div("feed-task-title", mk.text)), div("feed-task-line", task.line));
  const open = button("Open task", { onClick: task.open });
  open.classList.add("feed-task-open");
  open.setAttribute("aria-label", `Open task: ${mk.text}`);
  row.append(dot, words, ...(isNews(task.status) ? [div("feed-time", when)] : []), ...(task.file === undefined ? [] : [fileButton(mk.text, task.file)]), open);
  return row;
}

export function markerRow(mk: FeedMarker, now: number, locale?: string | readonly string[]): HTMLElement {
  if (mk.task !== undefined) return taskRow(mk, mk.task, formatWhen(mk.at, now, locale));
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
  let olderFailed = false;
  let leftTop = false;
  let disposed = false;
  let lastPage = 0;
  let drawnPlaces = "";
  const canDraw = opts.canDraw ?? ((): boolean => true);
  const lines = createActionLines(opts.memoryActions ?? {}, (key, focus) => {
    const rowOf = (): HTMLElement | undefined => [...scroller.querySelectorAll<HTMLElement>(".feed-row")].find((r) => r.dataset.key === key);
    const el = document.activeElement;
    const movable = el === null || el === document.body || (rowOf()?.querySelector(".feed-acts")?.contains(el) ?? false);
    render("keep");
    if (focus === undefined || !movable) return;
    const row = rowOf();
    row?.querySelector<HTMLElement>(`.${focus}`)?.focus({ preventScroll: true });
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
    drawnPlaces = placesOf(opts.markers?.list() ?? []);
    const items = interleave(msgs, opts.markers?.list() ?? [], feed.loaded() && !feed.hasOlder());
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      if ("marker" in it) { nodes.push(markerRow(it.marker, t, opts.locale)); continue; }
      const m = it.message;
      const run: FeedMessage[] = [m];
      for (let n = items[i + run.length]; m.forgotten && n !== undefined && !("marker" in n) && n.message.forgotten; n = items[i + run.length]) run.push(n.message);
      if (run.length > 1) { nodes.push(forgottenRunRow(run, t, opts.locale)); i += run.length - 1; continue; }
      const line = m.live || m.forgotten || m.role !== "engine" ? undefined : lines.build(m.key, m.actions);
      nodes.push(messageRow(m, t, opts.locale, line));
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
    btn.addEventListener("click", () => background(older(true), "conversation/feed-view"));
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

  function focusedControl(): (() => void) | undefined {
    const el = document.activeElement;
    const key = el instanceof HTMLElement && el !== scroller && scroller.contains(el) ? el.closest<HTMLElement>(".feed-row")?.dataset.key : undefined;
    if (key === undefined || !(el instanceof HTMLElement) || el.className === "") return undefined;
    const cls = `.${el.className.trim().split(/\s+/).join(".")}`;
    return () => [...scroller.querySelectorAll<HTMLElement>(".feed-row")].find((r) => r.dataset.key === key)?.querySelector<HTMLElement>(cls)?.focus({ preventScroll: true });
  }

  function fill(): void {
    if (feed.messages().length + lastPage > maxMessages || feed.messages().length >= maxMessages) return;
    if (!olderFailed && scroller.clientHeight > 0 && scroller.scrollHeight <= scroller.clientHeight && feed.hasOlder()) background(older(false), "conversation/feed-view");
  }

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

  function refreshMarkers(): void {
    background(opts.markers?.refresh().then(
      (marked) => { if (marked && feed.loaded() && !rewordTasks()) render(atBottom() ? "bottom" : "keep"); },
      () => {},
    ), "conversation/feed-view");
  }

  function rewordTasks(): boolean {
    const markers = opts.markers?.list() ?? [];
    if (placesOf(markers) !== drawnPlaces) return false;
    const bottom = atBottom();
    const rows = new Map([...scroller.querySelectorAll<HTMLElement>(".feed-task")].map((r) => [r.dataset.key, r]));
    for (const { key, task } of markers) {
      const line = rows.get(key)?.querySelector(".feed-task-line");
      if (line && task !== undefined && line.textContent !== task.line) line.textContent = task.line;
    }
    if (bottom) scroller.scrollTop = scroller.scrollHeight;
    return true;
  }

  function markersInView(): string[] {
    const box = scroller.getBoundingClientRect();
    return [...scroller.querySelectorAll<HTMLElement>(".feed-news")].flatMap((row) => {
      const { top, bottom, height } = row.getBoundingClientRect();
      return height > 0 && top >= box.top - 1 && bottom <= box.bottom + 1 && row.dataset.key !== undefined ? [row.dataset.key] : [];
    });
  }

  async function refresh(o: { reread?: boolean } = {}): Promise<FeedLoad> {
    refreshMarkers();
    const r = await (o.reread === true ? feed.reread() : feed.loadLatest());
    if (r.kind !== "ok") return r;
    const bottom = atBottom();
    const trimmed = bottom && feed.trim();
    if (r.changed || trimmed) render(bottom ? "bottom" : "keep");
    return r;
  }

  const onScroll = (): void => {
    if (scroller.scrollTop > TOP_SLACK_PX) { leftTop = true; return; }
    if (!olderFailed || leftTop) background(older(true), "conversation/feed-view");
  };
  scroller.addEventListener("scroll", onScroll);

  return {
    render,
    refresh,
    refreshMarkers,
    markersInView,
    dispose(): void {
      disposed = true;
      scroller.removeEventListener("scroll", onScroll);
    },
  };
}
