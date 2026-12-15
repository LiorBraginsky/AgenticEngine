/**
 * An HTTPS proxy on loopback that opens no tunnel (S8). Given to the daemon as HTTPS_PROXY, it
 * keeps every https request on this machine: it records where each one was going (the CONNECT
 * line's host:port) and answers 403, so nothing is sent on, and the request's contents (inside
 * the TLS that never starts) are never seen.
 */
import { createServer, type Server, type Socket } from "node:net";

export class RefusingProxy {
  /** host:port of every CONNECT received, in order. */
  readonly targets: string[] = [];
  private readonly sockets = new Set<Socket>();

  private constructor(private readonly server: Server, readonly port: number) {}

  static async start(): Promise<RefusingProxy> {
    const server = createServer();
    await new Promise<void>((res, rej) => {
      server.once("error", rej);
      server.listen(0, "127.0.0.1", () => res());
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("proxy has no port");
    const proxy = new RefusingProxy(server, address.port);
    server.on("connection", (socket) => proxy.accept(socket));
    return proxy;
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let head = "";
    socket.on("data", (chunk: Buffer) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n");
      if (end < 0) return;
      const [method, target] = head.slice(0, end).split(" ");
      this.targets.push(method === "CONNECT" && target !== undefined ? target : `(${method ?? "?"})`);
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      socket.removeAllListeners("data");
    });
  }

  /** The value for the daemon's HTTPS_PROXY. */
  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((res) => this.server.close(() => res()));
  }
}
