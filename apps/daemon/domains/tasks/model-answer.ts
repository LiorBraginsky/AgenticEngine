import { z } from "zod";
import type { ModelEvent, ModelRef } from "../models/index.js";

export type ToolCall = Extract<ModelEvent, { type: "tool_call" }>["call"];

const PROBLEMS = ["cut", "empty", "written_call"] as const;
export type AnswerProblem = (typeof PROBLEMS)[number];

const AnswerNote = z.object({
  problem: z.enum(PROBLEMS).optional(),
  replay: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});
export type AnswerNote = z.infer<typeof AnswerNote>;

export interface ModelAnswer {
  modelRef: string;
  text: string;
  calls: ToolCall[];
  problem?: AnswerProblem;
}

export const refKey = (ref: ModelRef): string => `${ref.provider}:${ref.model}${ref.endpoint ? `@${ref.endpoint}` : ""}`;

export function writeAnswerNote(answer: ModelAnswer): string | undefined {
  const replay = Object.fromEntries(answer.calls.flatMap((c, i) => (c.replay ? [[String(i), c.replay]] : [])));
  const note: AnswerNote = { ...(answer.problem ? { problem: answer.problem } : {}), ...(Object.keys(replay).length > 0 ? { replay } : {}) };
  return Object.keys(note).length > 0 ? JSON.stringify(note) : undefined;
}

export function readAnswerNote(raw: string | null): AnswerNote {
  return AnswerNote.safeParse(parseJson(raw)).data ?? {};
}

export function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function answerProblem(
  answer: { text: string; toolCalls: ToolCall[]; stopReason: string },
  toolNames: readonly string[],
): AnswerProblem | undefined {
  if (answer.toolCalls.length > 0) return answer.stopReason === "tool_use" || answer.stopReason === "end" ? undefined : "cut";
  if (answer.stopReason !== "end" && answer.text.trim() !== "") return "cut";
  if (answer.text.trim() === "") return "empty";
  return isWrittenCall(answer.text, toolNames) ? "written_call" : undefined;
}

const WrittenCall = z.object({ name: z.string().optional(), tool: z.string().optional(), function: z.object({ name: z.string() }).optional().catch(undefined) });

const TAGGED_CALL = /<(tool_call|function_call)>\s*([[{<][\s\S]*?)(?:<\/\1>|$)/g;

function isWrittenCall(text: string, toolNames: readonly string[]): boolean {
  if (text.replace(/<(tool_call|function_call)>[\s\S]*?(?:<\/\1>|$)/g, "").trim() === "") return true;
  const tagged = [...text.matchAll(TAGGED_CALL)].map((m) => m[2]!);
  if (tagged.some((body) => toolNames.some((name) => new RegExp(`\\b${RegExp.escape(name)}\\b`).test(body)))) return true;
  const fenced = [...text.matchAll(/```\w*\s*([\s\S]*?)```/g)].map((m) => m[1]!);
  const last = /^[[{][\s\S]*$/m.exec(text)?.[0];
  return [text, ...fenced, ...(last === undefined ? [] : [last])].some((part) => namesTool(part, toolNames));
}

function namesTool(text: string, toolNames: readonly string[]): boolean {
  const parsed = parseJson(text.trim());
  const call = WrittenCall.safeParse(Array.isArray(parsed) ? parsed[0] : parsed).data;
  const name = call?.name ?? call?.tool ?? call?.function?.name;
  return name !== undefined && toolNames.includes(name);
}
