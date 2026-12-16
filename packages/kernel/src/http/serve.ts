import type { Serve, Server } from "bun";

/** The only address the daemon listens on (ADR-0003 p.3). */
export const LOOPBACK_HOST = "127.0.0.1";

/** Bun.serve's options without a hostname: the kernel chooses it. */
export type LoopbackServeOptions<WebSocketData, R extends string = never> = Serve.Options<WebSocketData, R> & {
  hostname?: never;
};

/**
 * Starts the HTTP/WebSocket server on the loopback address. The hostname is set last, so a
 * caller that smuggles one in through a cast still binds to 127.0.0.1.
 */
export function serve<WebSocketData = undefined, R extends string = never>(
  options: LoopbackServeOptions<WebSocketData, R>,
): Server<WebSocketData> {
  // Cast: spreading an XOR union loses which branch it is; the hostname branch is the one meant.
  return Bun.serve<WebSocketData, R>({ ...options, hostname: LOOPBACK_HOST } as Serve.Options<WebSocketData, R>);
}
