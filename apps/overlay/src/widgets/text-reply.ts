import { closeButton } from "./card-chrome.js";

export function renderTextReply(host: HTMLElement, content: string, onDismiss?: () => void): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget text-reply-card";

  if (onDismiss !== undefined) card.appendChild(closeButton(onDismiss));

  const contentEl = document.createElement("div");
  contentEl.className = "text-reply-content";
  contentEl.textContent = content;
  card.appendChild(contentEl);

  host.appendChild(card);
}
