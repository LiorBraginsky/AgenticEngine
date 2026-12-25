import { closeButton } from "./card-chrome.js";
import { freeText } from "../ui/ds.js";
import { actionSummary, type FeedAction } from "../conversation/action-line.js";

export type TurnRole = "user" | "engine";

export interface Turn {
  readonly role: TurnRole;
  readonly text: string;
  readonly actions?: readonly FeedAction[];
}

export const MAX_VISIBLE_TURNS = 8;

export function renderConversation(host: HTMLElement, turns: readonly Turn[], onDismiss?: () => void): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget text-reply-card conversation-card";

  const head = document.createElement("div");
  head.className = "card-head";
  const orb = document.createElement("span");
  orb.className = "card-orb";
  orb.setAttribute("aria-hidden", "true");
  const name = document.createElement("span");
  name.className = "card-name";
  name.textContent = "Engine";
  head.append(orb, name);
  card.appendChild(head);

  if (onDismiss !== undefined) {
    card.appendChild(closeButton(onDismiss, "Close (Esc)"));
  }

  const list = document.createElement("div");
  list.className = "text-reply-content conversation";
  const visible = turns.slice(-MAX_VISIBLE_TURNS);
  const roles = visible.map((t) => t.role);
  const lastUser = roles.includes("user") ? roles.lastIndexOf("user") : roles.lastIndexOf("engine");
  visible.forEach((turn, i) => {
    const el = document.createElement("div");
    el.className = `turn turn-${turn.role}`;
    if (i < lastUser) el.classList.add("turn-past");
    el.textContent = turn.text;
    list.appendChild(freeText(el));
    if (turn.role === "engine" && turn.actions !== undefined && turn.actions.length > 0) {
      const line = document.createElement("div");
      line.className = "turn-acts";
      if (i < lastUser) line.classList.add("turn-past");
      line.textContent = actionSummary(turn.actions);
      list.appendChild(line);
    }
  });
  card.appendChild(list);
  host.appendChild(card);

  list.scrollTop = list.scrollHeight;
  pin?.disconnect();
  if (typeof ResizeObserver !== "undefined") {
    pin = new ResizeObserver(() => { list.scrollTop = list.scrollHeight; });
    pin.observe(list);
  }
}

let pin: ResizeObserver | undefined;

export const EV_CONVERSATION_RESET = "conversation-reset";
