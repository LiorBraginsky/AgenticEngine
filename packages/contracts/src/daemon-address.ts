export const DAEMON_HOST = "127.0.0.1";
export const DAEMON_PORT = 7777;

export const DAEMON_HTTP_BASE = `http://${DAEMON_HOST}:${DAEMON_PORT}`;
export const DAEMON_WS_URL = `ws://${DAEMON_HOST}:${DAEMON_PORT}`;

export function parseDaemonPort(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const port = Number(raw.trim());
  return port <= 65535 ? port : null;
}
