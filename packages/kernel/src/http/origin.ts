/**
 * Origin allowlist — layer 2 of the WS upgrade gate (spec §3.3, ADR-0003 p.5
 * un-deferred per Amendment 2026-05-30 + security-hardening spec §3.2).
 *
 * The per-install token (Sec-WebSocket-Protocol, ADR-0003 p.5) is now layer 1
 * and fires BEFORE this check. This allowlist catches cross-site browser tabs
 * that somehow obtain the token; it does NOT replace the token gate.
 *
 * ⚠️ known-gotcha #31: closed by the token gate (layer 1). Origin is still
 * spoofable by non-browser clients, but such clients need the token too.
 *
 * The dev server's Origin passes only in a dev daemon (AGENTIC_ENV=dev, which the app's
 * sidecar launch removes), read on every check: the packaged app never accepts it.
 */
import { hostEnv } from "../platform/host.js";

const allowed: ReadonlySet<string> = new Set([
  "tauri://localhost",      // Tauri v2 prod webview — macOS / Linux
  "http://tauri.localhost", // Tauri v2 prod webview — Windows / Android
]);
/** `tauri dev` (the Vite server, apps/overlay/vite.config.ts). */
const DEV_ORIGIN = "http://localhost:1420";

/** A copy whose add, delete and clear throw. Its contents can still be forced; the gate reads the private set, never this one. */
function readOnlyView(set: ReadonlySet<string>): ReadonlySet<string> {
  const view = new Set(set);
  const refuse = (): never => {
    throw new TypeError("the Origin allowlist is read-only");
  };
  for (const name of ["add", "delete", "clear"]) Object.defineProperty(view, name, { value: refuse });
  return Object.freeze(view);
}

export const ALLOWED_ORIGINS: ReadonlySet<string> = readOnlyView(allowed);

export function isOriginAllowed(origin: string | null): boolean {
  if (origin === null) return false;
  return allowed.has(origin) || (origin === DEV_ORIGIN && hostEnv().AGENTIC_ENV === "dev");
}
