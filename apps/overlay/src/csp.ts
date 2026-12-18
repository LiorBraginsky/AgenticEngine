/**
 * The Content-Security-Policy of each overlay page, put into its <head> as a <meta> by the Vite
 * plugin in vite.config.ts (dev server and build alike). A <meta> rather than Tauri's one global
 * `security.csp`, because the pages need different policies:
 *
 * - Most pages run only the app's own scripts, and talk to the daemon on 127.0.0.1 and to the
 *   Tauri shell (IPC). Nothing else may load or connect.
 * - The widget page hosts MCP Apps in a sandboxed srcdoc iframe (apps/app-csp.ts). A srcdoc
 *   document inherits its parent's policy on top of its own, so the widget page must allow what
 *   an app's own policy may allow: inline scripts and https resources. The app's own policy
 *   (default-src 'none' plus its declared https origins) is the real limit there.
 *
 * Every page: no plugins, no <base> elsewhere, no form posts. In dev, Vite's hot reload socket
 * (the dev server, localhost:1420) is allowed too.
 */

/** Pages that host MCP Apps (the widget window, and the dev-only UI gallery that shows one). */
const APP_HOSTS: ReadonlySet<string> = new Set(["widget.html", "ui-gallery.html"]);

const DAEMON = "http://127.0.0.1:* ws://127.0.0.1:*";
const TAURI_IPC = "ipc: http://ipc.localhost";
const DEV_SERVER = "ws://localhost:1420";
const EVERY_PAGE = ["object-src 'none'", "base-uri 'self'", "form-action 'none'"];

/** The policy of `page` (its file name, e.g. "index.html"); `dev` for the Vite dev server. */
export function pageCsp(page: string, dev: boolean): string {
  const connect = ["'self'", TAURI_IPC, DAEMON, ...(dev ? [DEV_SERVER] : [])];
  if (APP_HOSTS.has(page)) {
    return ["script-src 'self' 'unsafe-inline' blob: https:", `connect-src ${[...connect, "https:"].join(" ")}`, ...EVERY_PAGE].join("; ");
  }
  return [
    "default-src 'self'",
    // blob: the mic's AudioWorklet module (voice/mic-capture.ts), built from a constant string.
    "script-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    `connect-src ${connect.join(" ")}`,
    "frame-src 'none'",
    ...EVERY_PAGE,
  ].join("; ");
}
