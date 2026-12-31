import type { TaskMode } from "@agentic/contracts";
import { background, type Sandbox, type SandboxOpened, type SandboxOptions, type SandboxProblem } from "@agentic/kernel";
import { z } from "zod";
import type { BypassDoor, BypassStart } from "./bypass-door.js";
import { Output, readInto } from "./command-output.js";
import { allowedFor, foldersGiven, type Action } from "./decide.js";
import type { Refused } from "./gate.js";
import { allGrants } from "./grants.js";
import { placeId } from "./file-tools.js";
import { placeOf } from "./places.js";
import { freePort, untilAnswers, type TaskServers } from "./task-servers.js";
import type { Job, TaskWork } from "./task-work.js";
import type { TaskStep, TaskStore } from "./store.js";
import { BAD_CALL, readCall, withFailuresInWords, type TaskTool } from "./tool.js";

const SILENT_MS = 600_000;
const SLEPT_MS = 60_000;
const ANSWER_MS = 30_000;
const ARGV_CHARS_MAX = 16_000;
const STATUS_ROOM = 300;
const SANDBOX_CODES = [65, 71];

const CommandCall = z.strictObject({
  argv: z.array(z.string()).min(1),
  cwd: z.string().optional(),
  internet: z.boolean().optional(),
  keepRunning: z.boolean().optional(),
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
const MODE_CHANGED = "The person changed how tasks work just now, so nothing was run. Try again.";
const LOST = "Engine could not keep track of this command and stopped it, perhaps in the middle. Check the state before trying again.";
type Started = ReturnType<Sandbox["runSandboxed"]> | BypassStart;
type Start = (argv: readonly string[], options: SandboxOptions) => Started;
const NOT_STARTED: Record<Extract<Started, { ok: false }>["why"], string> = {
  bypass_off: MODE_CHANGED,
  bad_path: "Commands cannot run in this folder.",
  bad_port: "The command could not start.",
  bad_command: "The command could not start: check argv.",
  cannot_start: "The command could not start.",
};

export interface CommandToolDeps {
  store: TaskStore;
  home: string;
  work: TaskWork;
  servers: TaskServers;
  mode: () => TaskMode;
  bypass: BypassDoor;
  toolFolders: () => readonly string[];
  silentMs?: number;
  now?: () => number;
  answerMs?: number;
}

type Ended = { code: number; signal: string | number | null; silent: boolean };

async function runOne(
  start: Start,
  argv: readonly string[],
  options: SandboxOptions,
  onStart: (leader: number) => Promise<unknown>,
  onText: (text: string) => void,
  signal: AbortSignal,
  silentMs: number,
  now: () => number,
): Promise<Ended | { problem: string }> {
  const started = start(argv, options);
  if (!started.ok) return { problem: NOT_STARTED[started.why] };
  const { process: child, stop } = started.group;
  let silent = false;
  const listen = (): ReturnType<typeof setTimeout> => {
    const due = now() + silentMs;
    return setTimeout(() => {
      if (now() - due > SLEPT_MS) {
        timer = listen();
        return;
      }
      silent = true;
      background(stop(), "tasks");
    }, silentMs);
  };
  let timer = listen();
  const heard = (text: string): void => {
    clearTimeout(timer);
    if (!silent) timer = listen();
    onText(text);
  };
  const cancel = (): void => background(stop(), "tasks");
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const readings = [readInto(child.stdout, heard), readInto(child.stderr, heard)];
  let lost = false;
  const marked = onStart(child.pid).catch((err: unknown) => {
    notMarked(err);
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

function notMarked(err: unknown): void {
  console.error("[tasks] a command was stopped, its number could not be saved:", err instanceof Error ? err.name : "non-Error thrown");
}

interface Keeping {
  start: Start;
  argv: readonly string[];
  options: SandboxOptions;
  job: Job;
  output: Output;
  servers: TaskServers;
  taskId: string;
  signal: AbortSignal;
  answerMs: number;
}

async function keepOne({ start, argv, options, job, output, servers, taskId, signal, answerMs }: Keeping): Promise<Ended | { problem: string } | { port: number; answers: boolean }> {
  await servers.stop(taskId);
  const port = await freePort().catch(() => undefined);
  const started = signal.aborted || port === undefined ? undefined : start(argv, { ...options, port, env: { PORT: String(port) } });
  if (port === undefined || started?.ok !== true) {
    job.remove();
    return { problem: NOT_STARTED[started?.ok === false ? started.why : "cannot_start"] };
  }
  const { process: child, stop } = started.group;
  const readings = [child.stdout, child.stderr].map((stream) => readInto(stream, (text) => output.add(text)));
  const marked = job.mark(child.pid);
  let over = false;
  const ended = (async (): Promise<Ended> => {
    const code = await child.exited;
    over = true;
    await stop();
    await Promise.all(readings.map((r) => r.finish()));
    await marked.catch(() => undefined);
    job.remove();
    return { code, signal: child.signalCode, silent: false };
  })();
  servers.add(taskId, { port, stop: () => stop().then(() => ended) }, ended);
  try {
    await marked;
  } catch (err) {
    notMarked(err);
    await stop();
    await ended;
    return { problem: LOST };
  }
  const deadline = Date.now() + answerMs;
  const answers = await untilAnswers(port, () => !over && !signal.aborted && Date.now() < deadline);
  if (signal.aborted) await stop();
  return over || signal.aborted ? ended : { port, answers };
}

function statusOf({ code, signal, silent }: Ended, silentMs: number): string {
  if (silent) return `Stopped: it wrote nothing for ${Math.round(silentMs / 60_000)} minutes.`;
  return signal === null ? `Exit code ${code}.` : `Ended by ${signal}.`;
}

export const didRun = (output: string): boolean => /^(Exit code \d+|Ended by \w+|Stopped: [^\n]*|Running on port \d+)\.(\n|$)/.test(output);

const AS_PERSON = "bypass:";
const ABOUT_SANDBOX =
  "Run one program in an allowed folder and wait for it to end. argv is the program and its arguments, not a line for a shell. " +
  "It reads and changes only that folder; the rest of the person's files, their keys and saved sign-ins are closed to it. " +
  "There is no internet unless internet is true; then only port 443 is open. " +
  "Git works, but git config and git remote add do not. ";
const ABOUT_BYPASS =
  "Run one program as the person on their Mac, with their files, saved sign-ins and the internet, and wait for it to end. " +
  "argv is the program and its arguments, not a line for a shell. Nothing holds it back and nobody is asked first, so do only what the task needs. ";

export function commandTool(opened: SandboxOpened, deps: CommandToolDeps): TaskTool {
  const { store, home, work, servers, mode, bypass, toolFolders, silentMs = SILENT_MS, now: clock = Date.now, answerMs = ANSWER_MS } = deps;

  const prepared = (step: TaskStep): { action: Extract<Action, { kind: "command" }>; target: string } | Refused => {
    const asPerson = mode() === "bypass";
    if (!asPerson && !opened.ok) return { refused: closed(opened.problem) };
    const call: CommandCall | undefined = readCall(CommandCall, step);
    if (call === undefined || call.argv[0] === "" || call.argv.some((a) => a.includes("\0") || !a.isWellFormed())) return BAD_CALL;
    if (call.argv.join(" ").length > ARGV_CHARS_MAX) return { refused: `A command has at most ${ARGV_CHARS_MAX} characters. Put a long script in a file first.` };
    const given = foldersGiven(store.steps(step.taskId));
    const raw = call.cwd ?? (given.length === 1 ? given[0] : undefined);
    if (raw === undefined) return { refused: NO_FOLDER };
    const cwd = placeOf(raw, home);
    if (cwd?.isFolder !== true) return { refused: "There is no such folder. Give the full path of a folder in cwd.", ...(cwd ? { place: cwd } : {}) };
    return { action: { kind: "command", argv: call.argv, cwd, internet: call.internet === true, ...(call.keepRunning === true ? { keepRunning: true } : {}) }, target: asPerson ? `${AS_PERSON}${placeId(cwd)}` : placeId(cwd) };
  };

  return withFailuresInWords({
    def: {
      name: "run_command",
      description:
        (mode() === "bypass" ? ABOUT_BYPASS : ABOUT_SANDBOX) +
        "A program that writes nothing for 10 minutes is stopped. " +
        "For a server set keepRunning: Engine picks a free port and gives it in the variable PORT, the server must listen on it, and later commands of this task can open http://localhost:<port>. " +
        "It runs until the task ends, Engine restarts or you start another one; what it writes later is not shown, so send that to a file if you need it.",
      inputSchema: {
        type: "object",
        properties: {
          argv: { type: "array", items: { type: "string" }, minItems: 1 },
          cwd: { type: "string", description: "The folder to run in: full path, or a path that starts with ~/" },
          internet: { type: "boolean", description: "true only when the program must download or send something." },
          keepRunning: { type: "boolean", description: "true for a server that must go on while you do other steps." },
        },
        required: ["argv"],
      },
    },
    afterCrash: "leave",
    prepare: prepared,
    run: async (step, { action, target, maxChars, signal }) => {
      if (action.kind !== "command") return { text: BAD_CALL.refused };
      const identity = await work.identity();
      if (signal.aborted) return { text: MOVED };
      const asPerson = target.startsWith(AS_PERSON);
      if (asPerson !== (mode() === "bypass")) return { text: MODE_CHANGED };
      const now = prepared(step);
      if ("refused" in now || now.target !== target) return { text: MOVED };
      const { argv, cwd, internet, keepRunning } = action;
      const folder = asPerson ? cwd : allowedFor(cwd, allGrants(store.db), store.steps(step.taskId));
      if (folder === undefined) return { text: "This folder is not allowed for commands." };
      const start: Start = (command, how) => {
        if (asPerson) return bypass.start(command, cwd.path, how.env);
        return opened.ok ? opened.sandbox.runSandboxed(command, how) : { ok: false, why: "cannot_start" };
      };
      const job = work.make(step.taskId, step.n, identity);
      const { home: jobHome, tmp } = job;
      const port = servers.portOf(step.taskId);
      const options: SandboxOptions = { work: folder.path, cwd: cwd.path, home: jobHome, tmp, toolFolders: toolFolders(), internet, ...(port === undefined ? {} : { port }) };
      const output = new Output(Math.max(1, Math.floor((maxChars - STATUS_ROOM) / 2)));
      if (keepRunning) {
        const kept = await keepOne({ start, argv, options, job, output, servers, taskId: step.taskId, signal, answerMs });
        if ("problem" in kept) return { text: kept.problem };
        const said = output.text() || "It wrote nothing.";
        if (!("port" in kept)) return { text: `${statusOf(kept, silentMs)}\n${said}` };
        const state = kept.answers ? `http://localhost:${kept.port} answers.` : "Nothing answers on this port yet. The program must listen on the port in the variable PORT.";
        return { text: `Running on port ${kept.port}.\n${state}\n${said}` };
      }
      try {
        const ended = await runOne(start, argv, options, job.mark, (text) => output.add(text), signal, silentMs, clock);
        if ("problem" in ended) return { text: ended.problem };
        if (!asPerson && ended.signal === null && SANDBOX_CODES.includes(ended.code) && !signal.aborted) {
          const again = await runOne(start, ["/usr/bin/true"], options, () => Promise.resolve(), () => undefined, signal, silentMs, clock);
          if ("problem" in again || again.code !== 0) return { text: "The sandbox does not work now: it did not run a test command after this one either. This one ended with an error, and it may not have run. Do the work without commands and say so in the result." };
        }
        return { text: `${statusOf(ended, silentMs)}\n${output.text() || "It wrote nothing."}` };
      } finally {
        job.remove();
      }
    },
  });
}
