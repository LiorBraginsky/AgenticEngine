import { chmodSync, existsSync, unlinkSync } from "node:fs";
import type { Socket, SocketHandler } from "bun";

export type UnixSocket<Data = undefined> = Socket<Data>;
export type UnixSocketHandlers<Data = undefined> = SocketHandler<Data>;

export interface UnixListener {
  stop(closeActiveConnections?: boolean): void;
}

export function removeSocketFile(path: string): void {
  if (existsSync(path)) unlinkSync(path);
}

export function listenUnix<Data>(path: string, handlers: UnixSocketHandlers<Data>, opts: { mode: number }): UnixListener {
  removeSocketFile(path);
  const listener = Bun.listen<Data>({ unix: path, socket: handlers });
  try {
    chmodSync(path, opts.mode);
  } catch (err) {
    listener.stop(true);
    removeSocketFile(path);
    throw err;
  }
  return listener;
}

export function connectUnix<Data = undefined>(path: string, handlers: UnixSocketHandlers<Data>): Promise<UnixSocket<Data>> {
  return Bun.connect<Data>({ unix: path, socket: handlers });
}
