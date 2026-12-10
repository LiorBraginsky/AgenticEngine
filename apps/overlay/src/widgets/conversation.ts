/**
 * Conversation view: the current thread's turns in one card (user prompt + Engine answer),
 * newest at the bottom, older turns dimmed. Replaces the single-answer text card in the
 * widget window; the thread is cleared on dismiss (same lifecycle as before, CM-03).
 *
 * Reuses the text card's chrome and scroll container (.text-reply-card /
 * .text-reply-content) so the window's height logic in widget.ts keeps working.
 * textContent only, never innerHTML. DOM-only.
 */
import { closeButton } from "./card-chrome.js";

export type TurnRole = "user" | "engine";

export interface Turn {
  readonly role: TurnRole;
  readonly text: string;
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
    card.appendChild(closeButton(onDismiss, "Close and start a new conversation (Esc)"));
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
  });
  card.appendChild(list);
  host.appendChild(card);

  // Newest turn in view.
  list.scrollTop = list.scrollHeight;
}

/** Pure helper: append a turn, dropping empty text. */
export function appendTurn(turns: readonly Turn[], role: TurnRole, text: string): Turn[] {
  const trimmed = text.trim();
  return trimmed === "" ? [...turns] : [...turns, { role, text: trimmed }];
}

/**
 * The current thread as the widget shows it. The prompt arrives with the loader and
 * becomes a turn when the reply comes, whatever kind it is (text or picker), so the
 * view matches the thread the daemon keeps.
 */
export class ConversationLog {
  private turnsInternal: Turn[] = [];
  private pending: string | undefined;

  get turns(): readonly Turn[] { return this.turnsInternal; }

  /** The prompt sent but not answered yet. */
  get pendingPrompt(): string | undefined { return this.pending; }

  /** The turn ended without an answer (error): keep the prompt in the thread. */
  keepPrompt(): void { this.flushPrompt(); }

  /** A request was sent. A prompt left over from a reply-less turn is dropped. */
  requestSent(prompt: unknown): void {
    this.pending = typeof prompt === "string" ? prompt : undefined;
  }

  private flushPrompt(): void {
    if (this.pending !== undefined) this.turnsInternal = appendTurn(this.turnsInternal, "user", this.pending);
    this.pending = undefined;
  }

  /** A picker answered the prompt: keep the prompt in the thread. */
  pickerShown(): void { this.flushPrompt(); }

  textShown(content: string): readonly Turn[] {
    this.flushPrompt();
    this.turnsInternal = appendTurn(this.turnsInternal, "engine", content);
    return this.turnsInternal;
  }

  reset(): void {
    this.turnsInternal = [];
    this.pending = undefined;
  }
}

/** main → widget Tauri event: the conversation was dismissed, a new thread starts (CM-03). Intra-app only. */
export const EV_CONVERSATION_RESET = "conversation-reset";
