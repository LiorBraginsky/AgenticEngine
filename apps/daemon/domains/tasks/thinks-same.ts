import { background } from "@agentic/kernel";
import type { ModelClient, ThinkingChoice } from "../models/index.js";

const ASK_AGAIN_MS = 60_000;
const ANSWER_MS = 2_000;

export const alwaysSame = async (client: Pick<ModelClient, "thinkingChoice"> | undefined): Promise<boolean> =>
  client !== undefined && ((await client.thinkingChoice?.(AbortSignal.timeout(ANSWER_MS))) ?? "always_same") === "always_same";

export function createThinksSame(client: (ref: string) => Pick<ModelClient, "thinkingChoice"> | undefined, now: () => number): (ref: string) => boolean {
  const heard = new Map<string, { choice: ThinkingChoice; askedAt: number }>();
  const ask = async (ref: string, askedAt: number): Promise<void> => {
    const model = client(ref);
    if (model === undefined) return;
    const choice = model.thinkingChoice === undefined ? "always_same" : await model.thinkingChoice();
    heard.set(ref, { choice, askedAt });
  };
  return (ref) => {
    const last = heard.get(ref);
    if (last === undefined || now() - last.askedAt >= ASK_AGAIN_MS) {
      heard.set(ref, { choice: last?.choice ?? "unknown", askedAt: now() });
      background(ask(ref, now()), "tasks/thinks-same");
    }
    return heard.get(ref)?.choice === "always_same";
  };
}
