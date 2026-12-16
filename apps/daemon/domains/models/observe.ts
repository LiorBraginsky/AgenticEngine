/**
 * observeModelClient — a pass-through ModelClient that reports each request and
 * event to hooks. For probes and debugging only; it changes nothing it forwards.
 * Hooks receive prompt content: never wire them to an info-level log in production.
 */
import type { ModelClient, ModelEvent, ModelRequest } from "./types.js";

export interface ModelObserver {
  onRequest?: (req: ModelRequest) => void;
  onEvent?: (ev: ModelEvent) => void;
}

export function observeModelClient(client: ModelClient, hooks: ModelObserver): ModelClient {
  return {
    ref: client.ref,
    capabilities: client.capabilities,
    async *stream(req, signal) {
      hooks.onRequest?.(req);
      for await (const ev of client.stream(req, signal)) {
        hooks.onEvent?.(ev);
        yield ev;
      }
    },
  };
}
