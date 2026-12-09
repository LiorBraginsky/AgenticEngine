/**
 * Conversation view: the current thread's turns in one card (user prompt + Engine answer),
 * newest at the bottom, older turns dimmed. Replaces the single-answer text card in the
 * widget window; the thread is cleared on dismiss (same lifecycle as before, CM-03).
 *
 * Reuses the text card's chrome and scroll container (.text-reply-card /
 * .text-reply-content) so the window's height logic in widget.ts keeps working.
 * textContent only, never innerHTML. DOM-only.
 */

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

  if (onDismiss !== undefined) {
    const closeBtn = document.createElement("button");
    closeBtn.className = "cp-close";
    closeBtn.textContent = "× Close";
    closeBtn.title = "Close and start a new conversation (Esc)";
    closeBtn.addEventListener("click", onDismiss);
    card.appendChild(closeBtn);
  }

  const list = document.createElement("div");
  list.className = "text-reply-content conversation";
  const visible = turns.slice(-MAX_VISIBLE_TURNS);
  const lastEngine = visible.map((t) => t.role).lastIndexOf("engine");
  visible.forEach((turn, i) => {
    const el = document.createElement("div");
    el.className = `turn turn-${turn.role}`;
    if (turn.role === "engine" && i < lastEngine) el.classList.add("turn-past");
    if (turn.role === "user" && i < lastEngine - 1) el.classList.add("turn-past");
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

/** main → widget Tauri event: the conversation was dismissed, a new thread starts (CM-03). Intra-app only. */
export const EV_CONVERSATION_RESET = "conversation-reset";
