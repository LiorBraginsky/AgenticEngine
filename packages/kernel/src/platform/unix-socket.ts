import { chmodSync, existsSync, unlinkSync } from "node:fs";
import type { Socket, SocketHandler } from "bun";

/**
 * The door to Unix domain sockets: a local listener whose file mode the caller chooses, and a
 * client. The handlers are Bun's own socket handlers, passed through unchanged, so framing,
 * buffering and what a message means stay with the caller.
 */

export type UnixSocket<Data = undefined> = Socket<Data>;
export type UnixSocketHandlers<Data = undefined> = SocketHandler<Data>;

/** A listening socket. `stop(true)` also closes the connections that are open. */
export interface UnixListener {
  stop(closeActiveConnections?: boolean): void;
}

/** Removes whatever is at `path` if anything is there. Throws the file system's own error. */
export function removeSocketFile(path: string): void {
  if (existsSync(path)) unlinkSync(path);
}

/**
 * Listens on `path`, in this order: removes a file left at `path`, listens (the socket file is
 * created with the umask default), then sets `opts.mode` on the socket file. Throws on any step;
 * when the last step throws, the listener made by the step before is not stopped.
 */
export function listenUnix<Data>(path: string, handlers: UnixSocketHandlers<Data>, opts: { mode: number }): UnixListener {
  removeSocketFile(path);
  const listener = Bun.listen<Data>({ unix: path, socket: handlers });
  chmodSync(path, opts.mode);
  return listener;
}

/** Connects to the socket at `path`. Rejects when it cannot be reached. */
export function connectUnix<Data = undefined>(path: string, handlers: UnixSocketHandlers<Data>): Promise<UnixSocket<Data>> {
  return Bun.connect<Data>({ unix: path, socket: handlers });
}
