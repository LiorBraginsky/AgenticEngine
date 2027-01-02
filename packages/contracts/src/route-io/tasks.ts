import { z } from "zod";
import { THINKING_LEVELS } from "../thinking.js";

export const TASK_STATUSES = ["working", "waiting", "done", "failed", "stopped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_FAILURES = ["key", "credit", "model", "context", "crashing", "connection"] as const;
export type TaskFailure = (typeof TASK_FAILURES)[number];

export const TASK_PAUSES = ["offline", "busy", "away", "limit", "files"] as const;
export type TaskPause = (typeof TASK_PAUSES)[number];

export const TASK_MODES = ["manual", "auto", "bypass"] as const;
export type TaskMode = (typeof TASK_MODES)[number];

export const TASK_ANSWERS = ["once", "task", "always", "deny"] as const;
export type TaskAnswer = (typeof TASK_ANSWERS)[number];

export const TASK_STEP_KINDS = ["user", "model", "tool"] as const;
export type TaskStepKind = (typeof TASK_STEP_KINDS)[number];

export const TASK_STEP_STATUSES = ["queued", "waiting", "started", "done", "unknown"] as const;
export type TaskStepStatus = (typeof TASK_STEP_STATUSES)[number];

const ExactText = z.object({ text: z.string(), truncated: z.boolean() });

export const TaskAsk = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), starts: z.enum(["task", "message"]), text: z.string(), folder: z.string().nullable() }),
  z.object({ kind: z.literal("file"), path: z.string(), exists: z.boolean(), cloud: z.boolean(), content: ExactText }),
  z.object({ kind: z.literal("folder"), path: z.string(), cloud: z.boolean() }),
  z.object({ kind: z.literal("internet"), folder: z.string(), lasting: z.boolean() }),
  z.object({
    kind: z.literal("connector"),
    connector: z.string(),
    tool: z.string(),
    input: ExactText,
    why: z.enum(["destructive", "local", "chosen", "manual"]),
  }),
  z.object({ kind: z.literal("change"), path: z.string(), folder: z.string(), action: z.enum(["create", "change", "delete"]), diff: ExactText }),
  z.object({ kind: z.literal("command"), argv: z.array(z.string()).min(1), folder: z.string(), cwd: z.string(), internet: z.boolean(), keepRunning: z.literal(true).optional() }),
  z.object({ kind: z.literal("plan"), plan: z.string() }),
  z.object({ kind: z.literal("move"), to: z.string() }),
]);
export type TaskAsk = z.infer<typeof TaskAsk>;
export type TaskAskKind = TaskAsk["kind"];

export const TaskCard = z.object({
  n: z.number().int().positive(),
  hash: z.string().min(1),
  answers: z.array(z.enum(TASK_ANSWERS)).min(1),
  ask: TaskAsk,
});
export type TaskCard = z.infer<typeof TaskCard>;

const TaskDoing = z.object({ tool: z.string(), target: z.string().nullable() });
const TaskCost = z.object({ usd: z.number().nonnegative().nullable(), unknownCalls: z.number().int().nonnegative() });

export const TaskModel = z.object({ ref: z.string().min(1), name: z.string(), service: z.string().nullable(), local: z.boolean() });
export type TaskModel = z.infer<typeof TaskModel>;

export const TaskRow = z.object({
  id: z.uuid(),
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  notAllowed: z.literal(true).optional(),
  model: TaskModel.optional(),
  thinking: z.union([z.enum(THINKING_LEVELS), z.literal("always_same")]).optional(),
  reason: z.enum(TASK_FAILURES).nullable(),
  retryAt: z.number().nullable(),
  pausedBy: z.enum(TASK_PAUSES).nullable().optional(),
  awayFrom: z.string().optional(),
  doing: TaskDoing.nullable(),
  resultLine: z.string().nullable(),
  cost: TaskCost,
  card: TaskCard.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  endedAt: z.number().nullable(),
});
export type TaskRow = z.infer<typeof TaskRow>;

export const TasksReply = z.object({ mode: z.enum(TASK_MODES), tasks: z.array(TaskRow), thinkSame: z.array(z.string()).optional() });
export type TasksReply = z.infer<typeof TasksReply>;

export const TaskStepLine = z.object({
  n: z.number().int().positive(),
  kind: z.enum(TASK_STEP_KINDS),
  status: z.enum(TASK_STEP_STATUSES),
  tool: z.string().nullable(),
  target: z.string().nullable(),
  text: z.string().nullable(),
  notDone: z.enum(["denied", "refused"]).optional(),
});
export type TaskStepLine = z.infer<typeof TaskStepLine>;

export const TaskViewReply = z.object({
  task: TaskRow,
  result: z.string().nullable(),
  steps: z.array(TaskStepLine),
  sources: z.array(z.string()).optional(),
  file: z.object({ name: z.string(), opens: z.boolean() }).optional(),
});
export type TaskViewReply = z.infer<typeof TaskViewReply>;

export const TaskModeRequest = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.enum(["manual", "auto"]) }),
  z.strictObject({ mode: z.literal("bypass"), confirm: z.literal(true) }),
]);
export type TaskModeRequest = z.infer<typeof TaskModeRequest>;
export const TaskModeReply = z.object({ mode: z.enum(TASK_MODES), allowedFolders: z.number().int().nonnegative() });
export type TaskModeReply = z.infer<typeof TaskModeReply>;

export const AllowedFolder = z.object({ id: z.uuid(), path: z.string(), internet: z.boolean() });
export type AllowedFolder = z.infer<typeof AllowedFolder>;
export const AllowedFoldersReply = z.object({ folders: z.array(AllowedFolder) });
export type AllowedFoldersReply = z.infer<typeof AllowedFoldersReply>;
export const FolderRemoveRequest = z.strictObject({ id: z.uuid() });
export type FolderRemoveRequest = z.infer<typeof FolderRemoveRequest>;

export const TaskReply = z.object({ task: TaskRow });
export type TaskReply = z.infer<typeof TaskReply>;

export const TASK_MESSAGE_MAX_CHARS = 8000;

export const TaskAnswerRequest = z.strictObject({ n: z.number().int().positive(), hash: z.string().min(1).max(128), answer: z.enum(TASK_ANSWERS) });
export type TaskAnswerRequest = z.infer<typeof TaskAnswerRequest>;
export const TaskContinueRequest = z.strictObject({ model: z.string().min(1).max(300).nullable().optional() });
export type TaskContinueRequest = z.infer<typeof TaskContinueRequest>;
export const TaskThinkingRequest = z.strictObject({ thinking: z.enum(THINKING_LEVELS) });
export type TaskThinkingRequest = z.infer<typeof TaskThinkingRequest>;
export const TaskMessageRequest = z.strictObject({ text: z.string().trim().min(1).max(TASK_MESSAGE_MAX_CHARS) });
export type TaskMessageRequest = z.infer<typeof TaskMessageRequest>;

export const TASK_REFUSALS = ["bad_body", "too_large", "not_found", "changed", "not_waiting", "not_offered", "wrong_status", "unknown_model", "not_saved", "no_file", "not_opened"] as const;
export const TaskRefusal = z.object({ error: z.enum(TASK_REFUSALS) });
export type TaskRefusal = z.infer<typeof TaskRefusal>;

export const TASKS_TIMEOUT_MS = 5000;
