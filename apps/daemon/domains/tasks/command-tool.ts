import { background, type Sandbox, type SandboxOpened, type SandboxOptions, type SandboxProblem } from "@agentic/kernel";
import { z } from "zod";
import { Output, readInto } from "./command-output.js";
import { allowedFor, foldersGiven, type Action } from "./decide.js";
import { allGrants } from "./grants.js";
import { placeId } from "./file-tools.js";
import { placeOf } from "./places.js";
import type { TaskWork } from "./task-work.js";
import type { TaskStep, TaskStore } from "./store.js";
import { BAD_CALL, readCall, withFailuresInWords, type TaskTool } from "./tool.js";

const SILENT_MS = 600_000;
const ARGV_CHARS_MAX = 16_000;
const STATUS_ROOM = 300;
const SANDBOX_CODES = [65, 71];

const CommandCall = z.strictObject({
  argv: z.array(z.string()).min(1),
  cwd: z.string().optional(),
  internet: z.boolean().optional(),
});
type CommandCall = z.infer<typeof CommandCall>;

const WHY: Record<SandboxProblem, string> = {
  not_macos: "the sandbox for commands exists only on macOS",
  cannot_run: "the sandbox of this Mac did not run its test",
  writes_outside: "the sandbox let a test command write outside its folder",
  reads_outside: "the sandbox let a test command read outside its folder",
  reaches_engine: "the sandbox let a test command reach Engine",
  sees_processes: "the sandbox let a test command see other programs",
};
const closed = (problem: SandboxProblem): string => `Commands are off: ${WHY[problem]}. Do the work without commands and say so in the result.`;

const NO_FOLDER = "Say in cwd which folder to work in, with its full path.";
const MOVED = "The folder changed after this step was prepared, so nothing was run. Look at it again.";
const LOST = "Engine could not keep track of this command and stopped it, perhaps in the middle. Check the state before trying again.";
const NOT_STARTED: Record<Extract<ReturnType<Sandbox["runSandboxed"]>, { ok: false }>["why"], string> = {
  bad_path: "Commands cannot run in this folder.",
  bad_port: "The command could not start.",
  bad_command: "The command could not start: check argv.",
  cannot_start: "The command could not start.",
};

export interface CommandToolDeps {
  store: TaskStore;
  home: string;
  work: TaskWork;
  toolFolders: () => readonly string[];
  silentMs?: number;
}

type Ended = { code: number; signal: string | number | null; silent: boolean };

async function runOne(
  sandbox: Sandbox,
  argv: readonly string[],
  options: SandboxOptions,
  onStart: (leader: number) => Promise<unknown>,
  onText: (text: string) => void,
  signal: AbortSignal,
  silentMs: number,
): Promise<Ended | { problem: string }> {
  const started = sandbox.runSandboxed(argv, options);
  if (!started.ok) return { problem: NOT_STARTED[started.why] };
  const { process: child, stop } = started.group;
  let silent = false;
  const giveUp = (): void => {
    silent = true;
    background(stop(), "tasks");
  };
  let timer = setTimeout(giveUp, silentMs);
  const heard = (text: string): void => {
    clearTimeout(timer);
    if (!silent) timer = setTimeout(giveUp, silentMs);
    onText(text);
  };
  const cancel = (): void => background(stop(), "tasks");
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const readings = [readInto(child.stdout, heard), readInto(child.stderr, heard)];
  let lost = false;
  const marked = onStart(child.pid).catch((err: unknown) => {
    console.error("[tasks] a command was stopped, its number could not be saved:", err instanceof Error ? err.name : "non-Error thrown");
    lost = true;
    return stop();
  });
  try {
    const code = await child.exited;
    await stop();
    await Promise.all(readings.map((r) => r.finish()));
    await marked;
    if (lost) return { problem: LOST };
    return { code, signal: child.signalCode, silent };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

function statusOf({ code, signal, silent }: Ended, silentMs: number): string {
  if (silent) return `Stopped: it wrote nothing for ${Math.round(silentMs / 60_000)} minutes.`;
  return signal === null ? `Exit code ${code}.` : `Ended by ${signal}.`;
}

export const didRun = (output: string): boolean => /^(Exit code \d+|Ended by \w+|Stopped: [^\n]*)\.(\n|$)/.test(output);

export function commandTool(opened: SandboxOpened, deps: CommandToolDeps): TaskTool {
  const { store, home, work, toolFolders, silentMs = SILENT_MS } = deps;

  const prepared = (step: TaskStep): { action: Extract<Action, { kind: "command" }>; target: string } | { refused: string } => {
    const call: CommandCall | undefined = readCall(CommandCall, step);
    if (call === undefined || call.argv[0] === "" || call.argv.some((a) => a.includes("\0") || !a.isWellFormed())) return BAD_CALL;
    if (call.argv.join(" ").length > ARGV_CHARS_MAX) return { refused: `A command has at most ${ARGV_CHARS_MAX} characters. Put a long script in a file first.` };
    const given = foldersGiven(store.steps(step.taskId));
    const raw = call.cwd ?? (given.length === 1 ? given[0] : undefined);
    if (raw === undefined) return { refused: NO_FOLDER };
    const cwd = placeOf(raw, home);
    if (cwd?.isFolder !== true) return { refused: "There is no such folder. Give the full path of a folder in cwd." };
    return { action: { kind: "command", argv: call.argv, cwd, internet: call.internet === true }, target: placeId(cwd) };
  };

  return withFailuresInWords({
    def: {
      name: "run_command",
      description:
        "Run one program in an allowed folder and wait for it to end. argv is the program and its arguments, not a line for a shell. " +
        "It reads and changes only that folder; the rest of the person's files, their keys and saved sign-ins are closed to it. " +
        "There is no internet unless internet is true; then only port 443 is open. " +
        "Git works, but git config and git remote add do not. A program that writes nothing for 10 minutes is stopped, so do not start servers.",
      inputSchema: {
        type: "object",
        properties: {
          argv: { type: "array", items: { type: "string" }, minItems: 1 },
          cwd: { type: "string", description: "The folder to run in: full path, or a path that starts with ~/" },
          internet: { type: "boolean", description: "true only when the program must download or send something." },
        },
        required: ["argv"],
      },
    },
    afterCrash: "leave",
    prepare: (step) => (opened.ok ? prepared(step) : { refused: closed(opened.problem) }),
    run: async (step, { action, target, maxChars, signal }) => {
      if (!opened.ok) return { text: closed(opened.problem) };
      if (action.kind !== "command") return { text: BAD_CALL.refused };
      const now = prepared(step);
      if ("refused" in now || now.target !== target) return { text: MOVED };
      const { argv, cwd, internet } = action;
      const folder = allowedFor(cwd, allGrants(store.db), store.steps(step.taskId));
      if (folder === undefined) return { text: "This folder is not allowed for commands." };
      const job = work.make(step.taskId, step.n);
      try {
        const { home: jobHome, tmp } = job;
        const options: SandboxOptions = { work: folder.path, cwd: cwd.path, home: jobHome, tmp, toolFolders: toolFolders(), internet };
        const output = new Output(Math.max(1, Math.floor((maxChars - STATUS_ROOM) / 2)));
        const ended = await runOne(opened.sandbox, argv, options, job.mark, (text) => output.add(text), signal, silentMs);
        if ("problem" in ended) return { text: ended.problem };
        if (ended.signal === null && SANDBOX_CODES.includes(ended.code) && !signal.aborted) {
          const again = await runOne(opened.sandbox, ["/usr/bin/true"], options, () => Promise.resolve(), () => undefined, signal, silentMs);
          if ("problem" in again || again.code !== 0) return { text: "The sandbox does not work now: it did not run a test command after this one either. This one ended with an error, and it may not have run. Do the work without commands and say so in the result." };
        }
        return { text: `${statusOf(ended, silentMs)}\n${output.text() || "It wrote nothing."}` };
      } finally {
        job.remove();
      }
    },
  });
}
