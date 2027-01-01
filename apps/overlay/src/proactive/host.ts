import { emitTo, listen } from "@tauri-apps/api/event";
import type { WidgetWindow } from "../widgets/window.js";
import { WIDGET_LABEL } from "../widgets/events.js";
import { CardAction, type OutboxItem, type ProactiveApiDeps } from "./api.js";
import { EV_PROACTIVE_ACTION, EV_PROACTIVE_ACTION_DONE, EV_PROACTIVE_CLOSED, EV_PROACTIVE_DROP, EV_PROACTIVE_REFUSED, EV_PROACTIVE_SHOWN, EV_PROACTIVE_WAITING, EV_SHOW_PROACTIVE } from "./events.js";
import { canShowCard, ProactivePoller } from "./poller.js";
import { background } from "../lifecycle/background.js";

const PROACTIVE_ACK_MS = 5000;

export interface ProactiveHostDeps {
  api: ProactiveApiDeps;
  widget: WidgetWindow;
  turnRunning(): boolean;
  paletteOpen(): boolean;
  contentShown(): boolean;
  forgetContent(): void;
  arrived(item: OutboxItem): void;
  seen(item: OutboxItem): boolean;
  run(action: CardAction): Promise<boolean>;
}

export interface ProactiveHost {
  readonly showing: boolean;
  start(): void;
  drop(): void;
}

const tokenOf = (payload: unknown): unknown => (payload as { token?: unknown } | null)?.token;

export function createProactiveHost({ api, widget, turnRunning, paletteOpen, contentShown, forgetContent, arrived, seen, run }: ProactiveHostDeps): ProactiveHost {
  let shown: { item: OutboxItem; token: number; ackTimer: ReturnType<typeof setTimeout> | undefined } | undefined;
  let lastToken = 0;
  let waiting = 0;

  const tellWaiting = (token: number): void => void emitTo(WIDGET_LABEL, EV_PROACTIVE_WAITING, { token, count: waiting }).catch(() => {});

  const poller = new ProactivePoller({
    api,
    canShow: () => canShowCard({ turnRunning: turnRunning(), paletteOpen: paletteOpen(), cardShown: shown !== undefined, widgetHasContent: contentShown(), widgetVisible: widget.visible }),
    waiting: (count) => {
      if (count === waiting) return;
      waiting = count;
      if (shown !== undefined) tellWaiting(shown.token);
    },
    arrived,
    seen,
    show: (item) => {
      const token = ++lastToken;
      forgetContent();
      shown = { item, token, ackTimer: undefined };
      background(show(token, item), "proactive/host");
    },
  });

  const hideIfEmpty = (): void => {
    if (!contentShown()) widget.hide().catch(() => {});
  };

  function drop(): void {
    const p = shown;
    if (p === undefined) return;
    shown = undefined;
    clearTimeout(p.ackTimer);
    emitTo(WIDGET_LABEL, EV_PROACTIVE_DROP, { token: p.token }).catch(() => {});
    poller.requeue(p.item);
  }

  async function show(token: number, item: OutboxItem): Promise<void> {
    try {
      await widget.show();
    } catch {
    }
    if (shown?.token !== token) return;
    if (!widget.visible) {
      shown = undefined;
      poller.requeue(item);
      return;
    }
    shown.ackTimer = setTimeout(() => {
      if (shown?.token !== token) return;
      drop();
      hideIfEmpty();
    }, PROACTIVE_ACK_MS);
    emitTo(WIDGET_LABEL, EV_SHOW_PROACTIVE, { item, token }).catch(() => {});
  }

  function start(): void {
    background(listen<unknown>(EV_PROACTIVE_SHOWN, (event) => {
      if (shown === undefined || shown.token !== tokenOf(event.payload)) return;
      clearTimeout(shown.ackTimer);
      shown.ackTimer = undefined;
      tellWaiting(shown.token);
    }), "proactive/host");
    background(listen<unknown>(EV_PROACTIVE_REFUSED, (event) => {
      if (shown === undefined || shown.token !== tokenOf(event.payload)) return;
      clearTimeout(shown.ackTimer);
      poller.requeue(shown.item);
      shown = undefined;
    }), "proactive/host");
    poller.start();
    background(listen<unknown>(EV_PROACTIVE_CLOSED, (event) => {
      if (shown === undefined || shown.token !== tokenOf(event.payload)) return;
      const { item } = shown;
      clearTimeout(shown.ackTimer);
      shown = undefined;
      if ((event.payload as { requeue?: unknown } | null)?.requeue === true) poller.requeue(item);
      hideIfEmpty();
      poller.drain();
    }), "proactive/host");
    background(listen<unknown>(EV_PROACTIVE_ACTION, (event) => {
      const p = event.payload as { req?: unknown; action?: unknown } | null;
      const req = p?.req;
      if (typeof req !== "number") return;
      const reply = (ok: boolean): void => void emitTo(WIDGET_LABEL, EV_PROACTIVE_ACTION_DONE, { req, ok }).catch(() => {});
      const parsed = CardAction.safeParse(p?.action);
      if (!parsed.success) return reply(false);
      run(parsed.data).then(reply, () => reply(false));
    }), "proactive/host");
  }

  return { start, drop, get showing() { return shown !== undefined; } };
}
