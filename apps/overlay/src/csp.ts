const APP_HOSTS: ReadonlySet<string> = new Set(["widget.html", "ui-gallery.html"]);

const DAEMON = "http://127.0.0.1:* ws://127.0.0.1:*";
const TAURI_IPC = "ipc: http://ipc.localhost";
const DEV_SERVER = "ws://localhost:1420";
const EVERY_PAGE = ["object-src 'none'", "base-uri 'self'", "form-action 'none'"];

export function pageCsp(page: string, dev: boolean): string {
  const connect = ["'self'", TAURI_IPC, DAEMON, ...(dev ? [DEV_SERVER] : [])];
  if (APP_HOSTS.has(page)) {
    return ["script-src 'self' 'unsafe-inline' blob: https:", `connect-src ${[...connect, "https:"].join(" ")}`, "frame-src 'none'", ...EVERY_PAGE].join("; ");
  }
  return [
    "default-src 'self'",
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
