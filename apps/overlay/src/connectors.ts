/**
 * Connectors window entry point (Phase 3a D6). Hosts mountConnectorsPanel until the settings
 * screen does. Reads the per-install token Rust-side once (read_auth_token); the token rides the
 * Authorization header only (ADR-0013). The window hides on close (lib.rs), so the list is
 * re-fetched whenever it regains focus — e.g. after finishing an OAuth sign-in in the browser.
 */
import { mountConnectorsPanel } from "./connectors/panel.js";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";

async function main(): Promise<void> {
  const root = document.getElementById("connectors-root");
  if (root === null) return;
  let token = "";
  try { token = await readAuthToken(); } catch { token = ""; }
  if (token.length === 0) {
    const p = document.createElement("p");
    p.className = "cx-status";
    p.dataset.kind = "error";
    p.textContent = "No auth token found — is the engine installed?";
    root.appendChild(p);
    return;
  }
  const panel = mountConnectorsPanel(root, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token } });
  window.addEventListener("focus", () => { void panel.refresh(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void panel.refresh(); });
}

void main();
