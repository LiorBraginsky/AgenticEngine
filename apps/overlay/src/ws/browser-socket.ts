import type { WebSocketFactory } from "./types.js";

export const browserSocket: WebSocketFactory = (url, protocols) => {
  const s = new WebSocket(url, protocols);
  return {
    send: (d) => s.send(d),
    close: () => s.close(),
    addEventListener: (t, cb) =>
      s.addEventListener(t, (e) => cb({ data: (e as MessageEvent).data })),
  };
};
