/**
 * Headless Claude Code for voice (spec claude-code-headless-voice, phase 1b).
 *
 * When no engine-voice channel is connected, the daemon runs the user's own `claude` binary as
 * `claude -p` with stream-json in and out: one long-lived process, one user line per spoken turn,
 * and each `result` line's text goes to the speech sink. No terminal, no dialogs.
 *
 * Engine never touches Claude credentials: the binary signs in through Anthropic's own flow.
 * Privacy: no turn text, result text or stderr is logged; only exit codes and the session id.
 */
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, parse, resolve, sep } from "node:path";
import { z } from "zod";
import { startProcess } from "@agentic/kernel";
import { PERMISSION_PROMPT_TOOL } from "./approve-server.js";
import { MAX_BRIDGE_TEXT } from "./wire.js";

/** What Claude is told, on top of its own system prompt, because its answer is spoken. */
export const VOICE_SYSTEM_PROMPT = [
  "The user talks to you by voice through Engine, a voice assistant, and hears your final answer read aloud.",
  "End every turn with a short spoken summary: at most three plain sentences, no markdown, no code, no lists, no file paths unless asked.",
  "Answer in the language the user spoke.",
  "The user's words come from speech recognition and may contain recognition errors; ask briefly if something is unclear.",
].join(" ");

/** Most characters of a result handed to speech (the speech path keeps 3 sentences anyway). */
export const MAX_SPOKEN_RESULT = 2000;

/** The child process surface the runner needs (Bun.spawn's Subprocess satisfies it). */
export interface ClaudeProcess {
  readonly stdin: { write(data: string): unknown; flush?(): unknown; end?(): unknown };
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  kill(): void;
}

export type SpawnClaude = (cmd: string[], opts: { cwd: string; env: Record<string, string> }) => ClaudeProcess;

export interface HeadlessOptions {
  /** The folder Claude Code works in; null means `<dataDir>/claude-workspace`. Read per start. */
  folder: () => string | null;
  dataDir: string;
  env: Record<string, string | undefined>;
  /** Where spoken text goes (VoiceHub.announce through the bridge). */
  speak: (text: string) => void;
  spawn?: SpawnClaude;
  /** Finds the binary; injectable for tests. */
  findBinary?: (env: Record<string, string | undefined>) => string | undefined;
  log?: (line: string) => void;
  /**
   * Voice approvals (spec claude-code-voice-approvals): the `--mcp-config` file that starts
   * engine_approve, written at each start. undefined (or no option): prompts are denied instead.
   */
  approvalConfig?: () => string | undefined;
  /**
   * The Claude Code session to continue on first start (spec engine-master-agent). `fork`: start
   * a copy under a new id (`--fork-session`) so a session the user may still have open in their
   * own terminal is never written to by two processes.
   */
  resume?: { sessionId: string; fork: boolean };
  /** Called with each new session id Claude Code reports. */
  onSession?: (sessionId: string) => void;
  /** The `resume` session could not be continued (a new session was started instead). */
  onResumeFailed?: () => void;
  now?: () => number;
}

// ── stream-json output (untrusted: parsed, unknown lines ignored) ─────────

/** A session id goes back on the command line (`--resume`): never let it read as a flag. */
const SessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/);
const InitLine = z.object({ type: z.literal("system"), subtype: z.literal("init"), session_id: SessionId });
const ResultLine = z.object({
  type: z.literal("result"),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  // A bad id is dropped, not the answer: the result is still spoken.
  session_id: SessionId.optional().catch(undefined),
});

export type ParsedLine = { kind: "init"; sessionId: string } | { kind: "result"; text: string; error: boolean; sessionId?: string } | undefined;

export function parseClaudeLine(line: string): ParsedLine {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return undefined;
  }
  const init = InitLine.safeParse(json);
  if (init.success) return { kind: "init", sessionId: init.data.session_id };
  const res = ResultLine.safeParse(json);
  if (res.success) {
    return {
      kind: "result",
      text: (res.data.result ?? "").slice(0, MAX_SPOKEN_RESULT),
      error: res.data.is_error === true,
      ...(res.data.session_id ? { sessionId: res.data.session_id } : {}),
    };
  }
  return undefined;
}

/** One user turn as a stream-json input line. */
export function userLine(text: string): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: text.slice(0, MAX_BRIDGE_TEXT) } })}\n`;
}

// ── binary + environment ──────────────────────────────────────────────

/** Where installers put `claude` (a GUI-started daemon has a short PATH). */
export function userBinDirs(home: string): string[] {
  return [join(home, ".local", "bin"), join(home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin"];
}

export function findClaudeBinary(env: Record<string, string | undefined>): string | undefined {
  const explicit = env.AGENTIC_CLAUDE_BIN;
  if (explicit) return isAbsolute(explicit) && existsSync(explicit) ? explicit : undefined;
  const home = env.HOME ?? homedir();
  const dirs = [...(env.PATH ?? "").split(delimiter).filter((d) => isAbsolute(d)), ...userBinDirs(home)];
  for (const dir of dirs) {
    const p = join(dir, "claude");
    if (existsSync(p)) return p;
  }
  return undefined;
}

const PASSED_ENV = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR", "TERM"];

/**
 * The child's environment: only what a shell login would have. Nothing of the daemon's own
 * (AGENTIC_* token and ports, provider keys) reaches Claude Code.
 */
export function childEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (PASSED_ENV.includes(k) || k.startsWith("LC_")) out[k] = v;
  }
  const home = env.HOME ?? homedir();
  const path = [...userBinDirs(home), ...(env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(delimiter)];
  // Relative entries ("." or "bin") would let the working folder shadow real tools.
  out.PATH = [...new Set(path.filter((d) => isAbsolute(d)))].join(delimiter);
  out.HOME = home;
  return out;
}

const defaultSpawn: SpawnClaude = (cmd, opts) =>
  startProcess(cmd, { cwd: opts.cwd, env: opts.env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });

/**
 * The workspace is the disk root, the home folder, or a folder above home (symlinks resolved):
 * too broad for an auto-mode agent driven by voice.
 */
export function tooBroad(folder: string, home: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync(resolve(p));
    } catch {
      return resolve(p);
    }
  };
  const dir = real(folder);
  const h = real(home);
  return dir === parse(dir).root || h === dir || h.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** A folder with symlinks resolved (paths Claude Code reports are real paths). */
function realFolder(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

/** After the process exits, how long stdout may still drain. */
export const EXIT_DRAIN_MS = 2000;

// ── the runner ───────────────────────────────────────────────────────

export type HeadlessState = "stopped" | "idle" | "working";

/** How one forwarded turn ended: Claude Code's result text, or why there is none. */
export interface RunOutcome {
  ok: boolean;
  text: string;
}

/** Who gets a turn's result: a caller (Engine's tool), or undefined (spoken as it is). */
type Waiter = ((outcome: RunOutcome) => void) | undefined;

const STOPPED_EARLY = "Claude Code stopped before it answered.";

export class HeadlessClaudeCode {
  private proc: ClaudeProcess | undefined;
  private cwd: string | undefined;
  private sessionId: string | undefined;
  /** One entry per forwarded turn, oldest first: Claude Code answers turns in order. */
  private waiters: Waiter[] = [];
  /** The text of each forwarded turn, beside `waiters` (resent once if a resume fails). */
  private texts: string[] = [];
  /** Why the last start failed, for a caller to say in its own words. */
  private startError: string | undefined;
  private stopped = false;
  /** The asked-for session could not be continued: later starts begin a new one. */
  private resumeFailed = false;
  /** When a turn was last sent or answered (for idle clean-up). */
  private activityAt: number;
  private readonly spawnFn: SpawnClaude;
  private readonly find: (env: Record<string, string | undefined>) => string | undefined;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: HeadlessOptions) {
    this.spawnFn = opts.spawn ?? defaultSpawn;
    this.find = opts.findBinary ?? findClaudeBinary;
    this.log = opts.log ?? ((l) => console.log(l));
    this.activityAt = (opts.now ?? Date.now)();
  }

  /** When a turn was last sent or answered. */
  get lastActivity(): number {
    return this.activityAt;
  }

  /** The Claude Code session this runner continues (undefined until Claude Code reports one). */
  get session(): string | undefined {
    return this.sessionId;
  }

  /** A turn can be forwarded: the binary exists. */
  get available(): boolean {
    return this.find(this.opts.env) !== undefined;
  }

  /** The folder the running (or last) Claude Code works in. */
  get workingFolder(): string | undefined {
    return this.cwd;
  }

  get state(): HeadlessState {
    if (!this.proc) return "stopped";
    return this.waiters.length > 0 ? "working" : "idle";
  }

  /** Why a turn cannot be forwarded, for the user. undefined: it can. */
  get unavailableReason(): string | undefined {
    return this.available ? undefined : "Claude Code is not installed. Install it from claude.ai/install.sh and sign in once.";
  }

  /** Sends a spoken turn to Claude Code, starting it if needed. Its result is spoken as it is. */
  forward(text: string): boolean {
    const sent = this.send(text, undefined);
    if (sent === true) return true;
    if (sent) this.opts.speak(sent);
    return false;
  }

  /**
   * Hands a task to Claude Code for a caller (Engine's brain tool). `done` gets this task's
   * result, or why it stopped, exactly once. Returns undefined when sent, else why it was not.
   */
  run(task: string, done: (outcome: RunOutcome) => void): string | undefined {
    const sent = this.send(task, done);
    return sent === true ? undefined : (sent ?? "Claude Code could not be started.");
  }

  /** true: sent. A string: why not, to tell the user. undefined: not sent (stopped). */
  private send(text: string, waiter: Waiter): true | string | undefined {
    if (this.stopped) return undefined;
    // Claude Code may answer two queued messages with one result: a turn spoken in Claude Code
    // mode and a task from Engine's brain never share the process at the same time.
    if (this.waiters.length > 0 && (this.waiters[0] === undefined) !== (waiter === undefined)) {
      return "Claude Code is busy with another task. Try again when it is done.";
    }
    this.startError = undefined;
    const proc = this.proc ?? this.start();
    if (!proc) return this.startError;
    try {
      proc.stdin.write(userLine(text));
      // A child that died between turns rejects the flush (EPIPE); its exit is reported by onExit.
      void Promise.resolve(proc.stdin.flush?.()).catch(() => undefined);
    } catch {
      return undefined;
    }
    this.waiters.push(waiter);
    this.texts.push(text);
    this.activityAt = (this.opts.now ?? Date.now)();
    return true;
  }

  stop(): void {
    this.stopped = true;
    const proc = this.proc;
    this.proc = undefined;
    const lost = this.waiters;
    this.waiters = [];
    this.texts = [];
    for (const w of lost) w?.({ ok: false, text: STOPPED_EARLY });
    try {
      proc?.stdin.end?.();
    } catch {
      // already closed
    }
    proc?.kill();
  }

  private folder(): string {
    const chosen = this.opts.folder();
    const dir = chosen ?? join(this.opts.dataDir, "claude-workspace");
    if (chosen === null && !existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private start(): ClaudeProcess | undefined {
    const bin = this.find(this.opts.env);
    if (!bin) return undefined;
    let cwd: string;
    try {
      cwd = this.folder();
    } catch (err) {
      this.log(`[claude-code] workspace folder unavailable: ${(err as Error).message}`);
      return undefined;
    }
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      this.startError = "The Claude Code folder in settings does not exist.";
      return undefined;
    }
    if (tooBroad(cwd, this.opts.env.HOME || homedir())) {
      // An auto-mode agent over the whole disk or home folder is too broad for a spoken command.
      this.startError = "The Claude Code folder can't be the whole disk or your home folder. Choose a project folder in settings.";
      return undefined;
    }
    const cmd = [
      bin,
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "auto",
      ...this.permissionArgs(),
      "--append-system-prompt",
      VOICE_SYSTEM_PROMPT,
      ...this.resumeArgs(),
    ];
    let proc: ClaudeProcess;
    try {
      proc = this.spawnFn(cmd, { cwd, env: childEnv(this.opts.env) });
    } catch (err) {
      this.log(`[claude-code] could not start: ${(err as Error).message}`);
      return undefined;
    }
    this.proc = proc;
    this.cwd = realFolder(cwd);
    this.waiters = [];
    this.texts = [];
    this.log(`[claude-code] started ${bin}`);
    // Drain stdout before handling the exit, so a last result line (e.g. an error) is still spoken.
    // A grandchild that keeps the pipe open must not hold the exit forever: wait at most 2 s more.
    const reading = this.read(proc);
    void proc.exited
      .then((code) => Promise.race([reading, Bun.sleep(EXIT_DRAIN_MS)]).then(() => code))
      .then((code) => this.onExit(proc, code));
    return proc;
  }

  /** Continue our own session after a restart; else the one we were asked to continue. */
  private resumeArgs(): string[] {
    if (this.sessionId) return ["--resume", this.sessionId];
    const r = this.resumeFailed ? undefined : this.opts.resume;
    if (!r || !SessionId.safeParse(r.sessionId).success) return [];
    return ["--resume", r.sessionId, ...(r.fork ? ["--fork-session"] : [])];
  }

  /** Who answers a permission prompt: Engine by voice, else nobody (the call is denied). */
  private permissionArgs(): string[] {
    const config = this.opts.approvalConfig?.();
    if (config) return ["--mcp-config", config, "--permission-prompt-tool", PERMISSION_PROMPT_TOOL];
    return ["--permission-prompts", "none"];
  }

  private onExit(proc: ClaudeProcess, code: number): void {
    if (this.proc !== proc) return;
    this.proc = undefined;
    const lost = this.waiters;
    const lostTexts = this.texts;
    this.waiters = [];
    this.texts = [];
    this.log(`[claude-code] exited with code ${code}`);
    // Exited before it reported a session: the session to continue is gone or broken. Start a new
    // one and send the same turns again, once, so the user's task is not lost.
    if (this.sessionId === undefined && this.opts.resume && !this.resumeFailed) {
      this.resumeFailed = true;
      this.log("[claude-code] the session could not be continued; starting a new one");
      this.opts.onResumeFailed?.();
      if (!this.stopped) {
        let told = false;
        lost.forEach((w, i) => {
          const sent = this.send(lostTexts[i] ?? "", w);
          if (sent === true) return;
          const why = typeof sent === "string" ? sent : STOPPED_EARLY;
          if (w) w({ ok: false, text: why });
          else if (!told) {
            told = true;
            this.opts.speak(why);
          }
        });
        return;
      }
    }
    let spoken = false;
    for (const w of lost) {
      if (w) w({ ok: false, text: STOPPED_EARLY });
      else if (!spoken && !this.stopped) {
        spoken = true;
        this.opts.speak(`${STOPPED_EARLY} Say it again to restart it.`);
      }
    }
  }

  private async read(proc: ClaudeProcess): Promise<void> {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of proc.stdout) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line && this.proc === proc) this.onLine(line);
        }
        // A runaway line without a newline is dropped, not buffered forever.
        if (buf.length > 4_000_000) buf = "";
      }
    } catch {
      // the process went away; onExit reports it
    }
  }

  private onLine(line: string): void {
    const parsed = parseClaudeLine(line);
    if (!parsed) return;
    if (parsed.kind === "init") {
      if (parsed.sessionId !== this.sessionId) this.log(`[claude-code] session ${parsed.sessionId} (resume with: claude --resume ${parsed.sessionId})`);
      this.setSession(parsed.sessionId);
      return;
    }
    // While continuing an old session, an error before any init line means the resume failed
    // (the real CLI then reports a fresh, never-saved id): keep the turn for the retry in onExit.
    if (parsed.error && this.sessionId === undefined && this.opts.resume && !this.resumeFailed) {
      // Make sure it exits (a CLI that stayed alive would hold the turn forever): onExit retries.
      this.proc?.kill();
      return;
    }
    // Only a working session's id is kept (an error result can carry an id that was never saved).
    if (parsed.sessionId && !parsed.error) this.setSession(parsed.sessionId);
    this.activityAt = (this.opts.now ?? Date.now)();
    this.texts.shift();
    const waiter = this.waiters.shift();
    const text = parsed.error ? `Claude Code reported an error. ${parsed.text}`.trim() : parsed.text;
    if (waiter) waiter({ ok: !parsed.error, text });
    else if (text.trim()) this.opts.speak(text);
  }

  private setSession(id: string): void {
    const changed = id !== this.sessionId;
    this.sessionId = id;
    if (changed) this.opts.onSession?.(id);
  }
}
