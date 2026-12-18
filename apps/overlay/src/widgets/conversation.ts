/**
 * Conversation view: the latest turns of the one conversation in one card (user prompt + Engine
 * answer), newest at the bottom, older turns dimmed. The turns come from card-feed.ts.
 *
 * Reuses the text card's chrome and scroll container (.text-reply-card /
 * .text-reply-content) so the window's height logic in widget.ts keeps working.
 * textContent only, never innerHTML. DOM-only.
 */
import { closeButton } from "./card-chrome.js";
import { actionSummary, type FeedAction } from "../conversation/action-line.js";

export type TurnRole = "user" | "engine";

export interface Turn {
  readonly role: TurnRole;
  readonly text: string;
  /** An Engine answer's memory actions (the feed's): the card shows only their one-line summary. */
  readonly actions?: readonly FeedAction[];
}

/** Keep the card light: only the last few turns are shown. */
export const MAX_VISIBLE_TURNS = 8;

export function renderConversation(host: HTMLElement, turns: readonly Turn[], onDismiss?: () => void): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget text-reply-card conversation-card";

  // Header row (board R-WGT): who is speaking, then the round × on the right.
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
  // Everything before the latest user prompt is history; the latest exchange stays bright.
  const roles = visible.map((t) => t.role);
  // No prompt in view (cut off by the cap): the newest answer is the current one.
  const lastUser = roles.includes("user") ? roles.lastIndexOf("user") : roles.lastIndexOf("engine");
  visible.forEach((turn, i) => {
    const el = document.createElement("div");
    el.className = `turn turn-${turn.role}`;
    if (i < lastUser) el.classList.add("turn-past");
    el.textContent = turn.text;
    list.appendChild(el);
    // What Engine did with memory: the collapsed line only (the palette and History open it).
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

  // Newest turn in view, also after the window caps the list's height a frame later.
  list.scrollTop = list.scrollHeight;
  pin?.disconnect();
  if (typeof ResizeObserver !== "undefined") {
    pin = new ResizeObserver(() => { list.scrollTop = list.scrollHeight; });
    pin.observe(list);
  }
}

/** Keeps the shown card's list at its newest turn when its box changes size. One at a time. */
let pin: ResizeObserver | undefined;

/** main → widget Tauri event: the card was closed; the next card re-reads the daemon. Intra-app only. */
export const EV_CONVERSATION_RESET = "conversation-reset";
