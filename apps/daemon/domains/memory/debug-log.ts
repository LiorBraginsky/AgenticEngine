import { hostEnv } from "@agentic/kernel";

export const MEMORY_DEBUG = (): boolean => hostEnv()["MEMORY_DEBUG"] === "1";

function stageEnabled(stage: string): boolean {
  const raw = hostEnv()["MEMORY_DEBUG"];
  if (raw === undefined || raw === "") return false;
  if (raw === "1") return true;
  return raw
    .split(",")
    .map((s) => s.trim())
    .includes(stage);
}

export function memDebug(
  stage: "distill" | "retrieve" | "forget" | "inject" | "action" | "search",
  payload: Record<string, unknown>,
): void {
  if (!stageEnabled(stage)) return;
  const line = JSON.stringify({ stage, ...payload });
  console.error(`[memory-debug] ${stage} ${line}`);
}

export function previewStr(s: string, maxLen = 80): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen);
}
