import type { TaskStep } from "./store.js";
import type { TaskTool } from "./tool.js";
import type { StepText } from "./texts.js";
import { numbered } from "./decide-fixtures.js";
import type { EngineSaysPort } from "./news.js";

export const stepOf = (call: unknown): TaskStep => numbered([{ input: typeof call === "string" ? call : JSON.stringify(call) }])[0]!;

export async function use(tool: TaskTool, step: TaskStep, maxChars = 10_000, between: () => void = () => undefined): Promise<StepText> {
  const prepared = await tool.prepare(step);
  if ("refused" in prepared) return { text: `refused: ${prepared.refused}` };
  between();
  return tool.run(step, { ...prepared, maxChars, signal: new AbortController().signal });
}

export const noTalk: EngineSaysPort = { recent: () => [], say: () => undefined, lastSaidAt: () => Number.POSITIVE_INFINITY };
