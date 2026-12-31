import { button, el, freeText } from "../ui/ds.js";
import { closeButton } from "../widgets/card-chrome.js";
import type { CardEvent, CardAction, CardEventResult, OutboxItem, ProactiveAction } from "./api.js";
import { background } from "../lifecycle/background.js";

export interface CardHandlers {
  event(ev: CardEvent): Promise<CardEventResult>;
  action(a: CardAction): Promise<boolean>;
  close(): void;
  onLayoutChange?(): void;
}

const KIND_LABEL: Record<OutboxItem["trigger"]["kind"], string> = { ritual: "Ritual", reminder: "Reminder", handoff: "Ready for you", task: "Task", limit: "Limit" };

export function renderProactiveCard(host: HTMLElement, item: OutboxItem, h: CardHandlers): void {
  const { note, links, why, actions } = cardParts(item, h);
  const card = el("div", "color-picker-widget proactive-card");
  card.setAttribute("role", "status");
  card.dataset["proactiveId"] = item.id;

  const head = el("div", "proactive-head");
  head.append(el("span", "proactive-state", [el("span", "proactive-kind", [item.trigger.label ? `${KIND_LABEL[item.trigger.kind]} · ${item.trigger.label}` : KIND_LABEL[item.trigger.kind]])]));
  head.append(el("span", "proactive-tools", [closeButton(() => {
    background(h.event("dismissed"), "proactive/card");
    h.close();
  })]));
  card.append(head);
  card.append(freeText(el("p", "proactive-text", [item.text])));

  card.append(actions, links, why, note);
  host.replaceChildren(card);
}

const ACTION_LABEL: Record<ProactiveAction["kind"], string> = { start_ritual: "Start", open_task: "Open task", open_limits: "Open Limits", go_on_this_month: "Go on this month", open_commitments: "Open" };

export interface CardParts {
  say: (text: string) => void;
  note: HTMLElement;
  links: HTMLElement;
  why: HTMLElement;
  actions: HTMLElement;
}

export function cardParts(item: OutboxItem, h: CardHandlers, never = "Never speak for this"): CardParts {
  const note = el("p", "proactive-note");
  note.hidden = true;
  const say = (text: string): void => {
    note.textContent = text;
    note.hidden = false;
    h.onLayoutChange?.();
  };

  const actions = el("div", "proactive-actions");
  if (item.canSay && item.state !== "spoken" && item.trigger.kind !== "task") {
    const sayBtn = button("Say it", {
      onClick: () => {
        sayBtn.disabled = true;
        background(h.event("say").then((r) => {
          if (r === "voice_off") say("Turn voice on to hear it.");
          else if (r === "busy") say("Engine is talking. Try again in a moment.");
          else if (r === "say_off") say("Speak first is off in Settings → Voice and language.");
          else if (r === "failed") say("Couldn't say it.");
          sayBtn.disabled = r === "ok";
        }), "proactive/card");
      },
    });
    sayBtn.dataset["proactive"] = "say";
    actions.append(sayBtn);
  }
  const doButton = (label: string, a: ProactiveAction, key: string, failure: string, kind: "primary" | "normal" = "primary"): void => {
    const act = button(label, {
      kind,
      onClick: () => {
        act.disabled = true;
        background(h.action(a).then((ok) => {
          if (ok) {
            background(h.event("opened"), "proactive/card");
            h.close();
          }
          else {
            act.disabled = false;
            say(failure);
          }
        }), "proactive/card");
      },
    });
    act.dataset["proactive"] = key;
    actions.append(act);
  };
  if (item.action?.kind === "open_limits" && item.action.ask) {
    doButton("Open Limits", { kind: "open_limits" }, "open", "Couldn't open it.", "normal");
    doButton("Go on this month", { kind: "go_on_this_month", ...item.action.ask }, "action", "Couldn't save that. Try Settings → Spending.");
  } else if (item.action) {
    doButton(ACTION_LABEL[item.action.kind], item.action, "action", item.action.kind === "start_ritual" ? "Couldn't start it." : "Couldn't open it.");
  }
  actions.hidden = actions.childElementCount === 0;

  const why = el("p", "proactive-why", [item.why]);
  why.hidden = true;
  const links = el("div", "proactive-links");
  const link = (label: string, key: string, onClick: () => void): HTMLButtonElement => {
    const b = button(label, { kind: "plain", onClick });
    b.classList.add("proactive-link");
    b.dataset["proactive"] = key;
    return b;
  };
  const closeOr = (ev: CardEvent, failure: string) => () =>
    background(h.event(ev).then((r) => (r === "ok" ? h.close() : say(failure))), "proactive/card");
  links.append(
    link("Why?", "why", () => {
      why.hidden = !why.hidden;
      if (!why.hidden) background(h.event("why"), "proactive/card");
      h.onLayoutChange?.();
    }),
  );
  const mayBeSaid = item.canSay || item.trigger.kind === "task";
  if (mayBeSaid) links.append(link("Don't speak today", "mute_today", closeOr("mute_today", "Couldn't mute. Try Settings → Voice and language.")));
  if (mayBeSaid && item.trigger.kind !== "reminder") links.append(link(never, "never", closeOr("never", "Couldn't save that. Try Settings → Voice and language.")));
  return { say, note, links, why, actions };
}
