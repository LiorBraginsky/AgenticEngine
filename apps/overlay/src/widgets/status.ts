/**
 * Status renderers for the widget window (Task 3.2, chunk 3).
 *
 * renderLoader: shows a spinner card while the LLM is thinking
 *               (loader is "until-replaced" — not timed).
 * renderStatus: shows a timed status card for error / timeout / cancelled variants.
 *
 * Both reuse the dark `.color-picker-widget` chrome from widget.css.
 * Content is always set via textContent — NEVER innerHTML (XSS safety, gotcha #9 spirit).
 * DOM-only, no Tauri, no WebSocket.
 */

export type StatusVariant = "error" | "timeout" | "cancelled";

/**
 * Renders a thinking-loader spinner card into `host`.
 * Replaces any previous content (host.replaceChildren).
 */
export function renderLoader(host: HTMLElement): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget status-loader-card";

  const spinner = document.createElement("div");
  spinner.className = "status-loader";

  // Optional muted "Thinking…" label — polished in chunk 4 appearance pass.
  // Class .status-loader-label is styled at ≤12px, rgba(245,245,247,0.6).
  const label = document.createElement("span");
  label.className = "status-loader-label";
  label.textContent = "Thinking…";

  card.appendChild(spinner);
  card.appendChild(label);
  host.appendChild(card);
}

/** What the Rust `restart_daemon` command did (apps/overlay/src-tauri/src/sidecar.rs). */
export type RestartOutcome = "starting" | "running" | "unavailable" | "failed";

import { button } from "../ui/ds.js";

/** The Engine could not be reached: the card offers Restart Engine (board R-WGT error card). */
export interface OfflineAction {
  restart: () => Promise<RestartOutcome>;
  /** The hint text changed (it may wrap): let the window refit. */
  onLayoutChange?: () => void;
}

export const OFFLINE_TITLE = "Engine isn't running";
export const OFFLINE_HINT = "I'll reconnect on my own. You can also restart it.";

/** The Rust reply, checked: anything unexpected reads as "unavailable". */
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

/**
 * Renders a timed status card into `host` for the given variant and message: a status dot, the
 * message as the title, and for an unreachable Engine (`offline`) a hint plus Restart Engine.
 * Replaces any previous content (host.replaceChildren).
 *
 * The dismiss timer is NOT managed here — main.ts drives it via HideScheduler.
 */
export function renderStatus(host: HTMLElement, variant: StatusVariant, message: string, offline?: OfflineAction): void {
  host.replaceChildren();

  const card = document.createElement("div");
  card.className = "color-picker-widget";

  const statusEl = document.createElement("div");
  // .status-card is the base class; .status-<variant> for variant-specific styles.
  statusEl.className = `status-card status-${variant}`;
  statusEl.setAttribute("role", variant === "error" ? "alert" : "status");

  const dot = document.createElement("span");
  dot.className = "status-dot";
  dot.setAttribute("aria-hidden", "true");

  const body = document.createElement("span");
  body.className = "status-body";
  const title = document.createElement("span");
  title.className = "status-title";
  // textContent only — never innerHTML (message is an unconstrained string).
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
            // Another try makes sense only when nothing started.
            btn.disabled = outcome === "starting" || outcome === "running";
            offline.onLayoutChange?.();
          })
          .catch(() => {/* card already gone */});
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
