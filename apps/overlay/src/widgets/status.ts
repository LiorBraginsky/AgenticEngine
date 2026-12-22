export type StatusVariant = "error" | "timeout" | "cancelled";

export function renderLoader(host: HTMLElement): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget status-loader-card";

  const spinner = document.createElement("div");
  spinner.className = "status-loader";

  const label = document.createElement("span");
  label.className = "status-loader-label";
  label.textContent = "Thinking…";

  card.appendChild(spinner);
  card.appendChild(label);
  host.appendChild(card);
}

export type RestartOutcome = "starting" | "running" | "unavailable" | "failed";

import { button } from "../ui/ds.js";

export interface OfflineAction {
  restart: () => Promise<RestartOutcome>;
  onLayoutChange?: () => void;
}

export const OFFLINE_TITLE = "Engine isn't running";
export const OFFLINE_HINT = "I'll reconnect on my own. You can also restart it.";

export function parseRestartOutcome(v: unknown): RestartOutcome {
  return v === "starting" || v === "running" || v === "failed" ? v : "unavailable";
}

export function restartMessage(outcome: RestartOutcome): string {
  switch (outcome) {
    case "starting": return "Starting Engine… I'll reconnect in a few seconds.";
    case "running": return "Engine is running again. Try again.";
    case "unavailable": return "Can't restart it from here. Quit and reopen Engine.";
    case "failed": return "Engine didn't start. Quit and reopen Engine.";
  }
}

export function renderStatus(host: HTMLElement, variant: StatusVariant, message: string, offline?: OfflineAction): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget";

  const statusEl = document.createElement("div");
  statusEl.className = `status-card status-${variant}`;
  statusEl.setAttribute("role", variant === "error" ? "alert" : "status");

  const dot = document.createElement("span");
  dot.className = "status-dot";
  dot.setAttribute("aria-hidden", "true");

  const body = document.createElement("span");
  body.className = "status-body";
  const title = document.createElement("span");
  title.className = "status-title";
  title.textContent = message;
  body.appendChild(title);

  if (offline !== undefined) {
    const hint = document.createElement("span");
    hint.className = "status-sub";
    hint.textContent = OFFLINE_HINT;
    const btn = button("Restart Engine", {
      onClick: () => {
        if (btn.disabled) return;
        btn.disabled = true;
        hint.textContent = "Starting Engine…";
        offline.onLayoutChange?.();
        offline.restart()
          .catch((): RestartOutcome => "unavailable")
          .then((outcome) => {
            hint.textContent = restartMessage(outcome);
            btn.disabled = outcome === "starting" || outcome === "running";
            offline.onLayoutChange?.();
          })
          .catch(() => {});
      },
    });
    btn.classList.add("status-restart");
    const actions = document.createElement("span");
    actions.className = "status-actions";
    actions.appendChild(btn);
    body.append(hint, actions);
  }

  statusEl.append(dot, body);
  card.appendChild(statusEl);
  host.appendChild(card);
}
