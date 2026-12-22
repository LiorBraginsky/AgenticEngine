export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    cb: (ev: { data?: unknown }) => void,
  ): void;
}

export type WebSocketFactory = (url: string, protocols?: string | string[]) => WebSocketLike;
