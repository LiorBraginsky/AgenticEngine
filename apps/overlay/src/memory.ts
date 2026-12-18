/**
 * Memory window entry point. Reads the per-install token Rust-side once (read_auth_token), keeps
 * the connection banner driven by a token-gated liveness poll, and starts the window's UI
 * (controller.ts: a home list of sections, History and Facts) with the same token.
 * Token discipline (ADR-0013): Bearer header ONLY — never logged, never in a URL/query.
 * No auto-hide/linger timers (gotchas #33/#34) — this is a normal, user-closed window.
 *
 * The window survives close (hidden, not destroyed), so a one-shot fetch at load goes stale.
 * `createMemoryLiveness` re-checks periodically and on focus/visibility; that is a read-only
 * status poll that never changes window visibility.
 */
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import { createMemoryLiveness, type ShellState } from "./memory-liveness.js";
import { createMemoryController } from "./memory/controller.js";
import { applyTheme } from "./ui/ds.js";
import { getAppearance } from "./appearance/prefs.js";

const THREADS_URL = `${DAEMON_HTTP_BASE}/memory/threads`;

/** The banner speaks only when something is wrong; connected, it stays out of the way. */
function renderBanner(state: ShellState): void {
  const el = document.getElementById("conn-state");
  if (el === null) return;
  el.dataset.state = state;
  el.hidden = state === "connected";
  el.textContent =
    state === "no-token"     ? "🔒 No auth token found — is the engine installed?" :
    state === "unreachable"  ? "Daemon unreachable — is the engine running?" :
    state === "unauthorized" ? "🔒 Token rejected — the engine did not accept this token." :
    /* connected */            "Connected";
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`missing #${id}`);
  return node;
}

async function main(): Promise<void> {
  applyTheme(getAppearance(localStorage).theme);
  let token: string;
  try { token = await readAuthToken(); }
  catch { renderBanner("no-token"); return; }
  if (!token) { renderBanner("no-token"); return; }

  // Built BEFORE the liveness poll so each poll result can be forwarded to it.
  const controller = createMemoryController({
    api: { fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token },
    els: { title: el("mem-title"), back: el("mem-back"), home: el("mem-home"), history: el("mem-history"), facts: el("mem-facts") },
  });
  controller.start();

  // The SAME per-poll result drives the banner and the open section, so they never contradict.
  const liveness = createMemoryLiveness({
    fetchFn: (u, i) => fetch(u, i), url: THREADS_URL, token,
    onState: (state) => { renderBanner(state); controller.onLivenessState(state); },
    intervalMs: 3000, isHidden: () => document.hidden,
  });
  liveness.start();
  // This webview is built hidden at app start and reused: on every show, follow the Appearance
  // setting, check the daemon and re-fetch what is on screen.
  const shown = (): void => { applyTheme(getAppearance(localStorage).theme); liveness.checkNow(); controller.onShown(); };
  window.addEventListener("focus", shown);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) shown(); });
}

void main();
