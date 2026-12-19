/** The Memory window's connection banner: it speaks only when something is wrong. */
import type { ShellState } from "../memory-liveness.js";

/** The parts of the banner element this writes (an HTMLElement in the window). */
export interface BannerEl {
  readonly dataset: Record<string, string | undefined>;
  /** Same type as HTMLElement.hidden in the DOM lib, which also allows "until-found". */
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
    /* connected */            "Connected";
}
