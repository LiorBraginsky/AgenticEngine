import type { ShellState } from "../memory-liveness.js";

export interface BannerEl {
  readonly dataset: Record<string, string | undefined>;
  hidden: boolean | "until-found";
  textContent: string | null;
}

export function renderBanner(el: BannerEl | null, state: ShellState): void {
  if (el === null) return;
  el.dataset.state = state;
  el.hidden = state === "connected";
  el.textContent =
    state === "no-token"     ? "🔒 No auth token found — is the engine installed?" :
    state === "unreachable"  ? "Daemon unreachable — is the engine running?" :
    state === "unauthorized" ? "🔒 Token rejected — the engine did not accept this token." :
    "Connected";
}
