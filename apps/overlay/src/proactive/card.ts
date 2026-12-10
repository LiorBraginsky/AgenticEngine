/**
 * The speak-first card (ADR-0022 §4, spec proactivity-speak-first D5): what Engine has for you,
 * with Why? / Mute today / Never for this, an optional "Say it" and the trigger's action button.
 * DOM only, createElement + textContent (the text comes from a model): never innerHTML.
 */
import { button } from "../ui/ds.js";
import { closeButton } from "../widgets/card-chrome.js";
import type { CardEvent, OutboxItem, ProactiveAction } from "./api.js";

export interface CardHandlers {
  /** Send a card event; resolves with what the daemon said. */
  event(ev: CardEvent): Promise<"ok" | "voice_off" | "failed">;
  /** Run the trigger's action; false when it could not start. */
  action(a: ProactiveAction): Promise<boolean>;
  /** The card is done (× or after Mute / Never / an action): hide it. */
  close(): void;
  /** The card's height changed. */
  onLayoutChange?(): void;
}

const KIND_LABEL: Record<OutboxItem["trigger"]["kind"], string> = { ritual: "Ritual", reminder: "Reminder", handoff: "Ready for you" };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function renderProactiveCard(host: HTMLElement, item: OutboxItem, h: CardHandlers): void {
  host.replaceChildren();
  const card = el("div", "color-picker-widget proactive-card");
  card.setAttribute("role", "status");
  card.dataset["proactiveId"] = item.id;

  const head = el("div", "proactive-head");
  head.append(el("span", "proactive-kind", item.trigger.label ? `${KIND_LABEL[item.trigger.kind]} · ${item.trigger.label}` : KIND_LABEL[item.trigger.kind]));
  head.append(closeButton(() => {
    void h.event("dismissed");
    h.close();
  }));
  card.append(head);
  card.append(el("p", "proactive-text", item.text));

  const note = el("p", "proactive-note");
  note.hidden = true;
  const say = (text: string): void => {
    note.textContent = text;
    note.hidden = false;
    h.onLayoutChange?.();
  };

  const actions = el("div", "proactive-actions");
  if (item.canSay && item.state !== "spoken") {
    const sayBtn = button("Say it", {
      icon: "mic",
      onClick: () => {
        sayBtn.disabled = true;
        void h.event("say").then((r) => {
          if (r === "voice_off") say("Turn voice on to hear it.");
          else if (r === "failed") say("Couldn't say it.");
          sayBtn.disabled = r === "ok";
        });
      },
    });
    sayBtn.dataset["proactive"] = "say";
    actions.append(sayBtn);
  }
  if (item.action) {
    const a = item.action;
    const act = button(a.kind === "start_ritual" ? "Start" : "Open", {
      kind: "primary",
      onClick: () => {
        act.disabled = true;
        void h.event("opened");
        void h.action(a).then((ok) => {
          if (ok) h.close();
          else {
            act.disabled = false;
            say("Couldn't start it.");
          }
        });
      },
    });
    act.dataset["proactive"] = "action";
    actions.append(act);
  }
  if (actions.childElementCount > 0) card.append(actions);

  const why = el("p", "proactive-why", item.why);
  why.hidden = true;
  const links = el("div", "proactive-links");
  const link = (label: string, key: string, onClick: () => void): HTMLButtonElement => {
    const b = el("button", "proactive-link", label);
    b.type = "button";
    b.dataset["proactive"] = key;
    b.addEventListener("click", onClick);
    return b;
  };
  links.append(
    link("Why?", "why", () => {
      why.hidden = !why.hidden;
      if (!why.hidden) void h.event("why");
      h.onLayoutChange?.();
    }),
    link("Mute today", "mute_today", () => {
      void h.event("mute_today").then((r) => (r === "ok" ? h.close() : say("Couldn't mute. Try Settings → Privacy.")));
    }),
    link("Never for this", "never", () => {
      void h.event("never").then((r) => (r === "ok" ? h.close() : say("Couldn't save that. Try Settings → Privacy.")));
    }),
  );
  card.append(links, why, note);
  host.append(card);
}
