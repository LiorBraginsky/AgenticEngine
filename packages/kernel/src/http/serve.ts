import type { Serve, Server } from "bun";

export const LOOPBACK_HOST = "127.0.0.1";

export type LoopbackServeOptions<WebSocketData, R extends string = never> = Serve.Options<WebSocketData, R> & {
  hostname?: never;
};

export function serve<WebSocketData = undefined, R extends string = never>(
  options: LoopbackServeOptions<WebSocketData, R>,
): Server<WebSocketData> {
  return Bun.serve<WebSocketData, R>({ ...options, hostname: LOOPBACK_HOST } as Serve.Options<WebSocketData, R>);
}
