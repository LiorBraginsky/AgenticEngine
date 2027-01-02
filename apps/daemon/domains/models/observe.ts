import type { ModelClient, ModelEvent, ModelRequest } from "./types.js";

export interface ModelObserver {
  onRequest?: (req: ModelRequest) => void;
  onEvent?: (ev: ModelEvent) => void;
}

export function observeModelClient(client: ModelClient, hooks: ModelObserver): ModelClient {
  return {
    ref: client.ref,
    capabilities: client.capabilities,
    ...(client.webSearch ? { webSearch: true } : {}),
    ...(client.taskRefusal ? { taskRefusal: client.taskRefusal } : {}),
    ...(client.taskPlan ? { taskPlan: client.taskPlan } : {}),
    ...(client.thinkingChoice ? { thinkingChoice: client.thinkingChoice } : {}),
    async *stream(req, signal) {
      hooks.onRequest?.(req);
      for await (const ev of client.stream(req, signal)) {
        hooks.onEvent?.(ev);
        yield ev;
      }
    },
  };
}
