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
import { delimiter, isAbsolute, join, parse, resolve, sep } from "node:path";
import { z } from "zod";
import { homeDir, startProcess } from "@agentic/kernel";
import { PERMISSION_PROMPT_TOOL } from "./approve-server.js";
import { MAX_BRIDGE_TEXT } from "./wire.js";

export const VOICE_SYSTEM_PROMPT = [
  "The user talks to you by voice through Engine, a voice assistant, and hears your final answer read aloud.",
  "End every turn with a short spoken summary: at most three plain sentences, no markdown, no code, no lists, no file paths unless asked.",
  "Answer in the language the user spoke.",
  "The user's words come from speech recognition and may contain recognition errors; ask briefly if something is unclear.",
].join(" ");

export const MAX_SPOKEN_RESULT = 2000;

export interface ClaudeProcess {
  readonly stdin: { write(data: string): unknown; flush?(): unknown; end?(): unknown };
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  kill(): void;
}

export type SpawnClaude = (cmd: string[], opts: { cwd: string; env: Record<string, string> }) => ClaudeProcess;

export interface HeadlessOptions {
  folder: () => string | null;
  dataDir: string;
  env: Record<string, string | undefined>;
  speak: (text: string) => void;
  spawn?: SpawnClaude;
  findBinary?: (env: Record<string, string | undefined>) => string | undefined;
  log?: (line: string) => void;
  approvalConfig?: () => string | undefined;
  resume?: { sessionId: string; fork: boolean };
  onSession?: (sessionId: string) => void;
  onResumeFailed?: () => void;
  now?: () => number;
}

const SessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/);
const InitLine = z.object({ type: z.literal("system"), subtype: z.literal("init"), session_id: SessionId });
const ResultLine = z.object({
  type: z.literal("result"),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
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

export function userLine(text: string): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: text.slice(0, MAX_BRIDGE_TEXT) } })}\n`;
}

export function userBinDirs(home: string): string[] {
  return [join(home, ".local", "bin"), join(home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin"];
}

export function findClaudeBinary(env: Record<string, string | undefined>): string | undefined {
  const explicit = env.AGENTIC_CLAUDE_BIN;
  if (explicit) return isAbsolute(explicit) && existsSync(explicit) ? explicit : undefined;
  const home = env.HOME ?? homeDir();
  const dirs = [...(env.PATH ?? "").split(delimiter).filter((d) => isAbsolute(d)), ...userBinDirs(home)];
  for (const dir of dirs) {
    const p = join(dir, "claude");
    if (existsSync(p)) return p;
  }
  return undefined;
}

const PASSED_ENV = ["HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR", "TERM"];

export function childEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (PASSED_ENV.includes(k) || k.startsWith("LC_")) out[k] = v;
  }
  const home = env.HOME ?? homeDir();
  const path = [...userBinDirs(home), ...(env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(delimiter)];
  out.PATH = [...new Set(path.filter((d) => isAbsolute(d)))].join(delimiter);
  out.HOME = home;
  return out;
}

const defaultSpawn: SpawnClaude = (cmd, opts) =>
  startProcess(cmd, { cwd: opts.cwd, env: opts.env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });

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

function realFolder(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

export const EXIT_DRAIN_MS = 2000;

export type HeadlessState = "stopped" | "idle" | "working";

export interface RunOutcome {
  ok: boolean;
  text: string;
}

type Waiter = ((outcome: RunOutcome) => void) | undefined;

const STOPPED_EARLY = "Claude Code stopped before it answered.";

export class HeadlessClaudeCode {
  private proc: ClaudeProcess | undefined;
  private cwd: string | undefined;
  private sessionId: string | undefined;
  private waiters: Waiter[] = [];
  private texts: string[] = [];
  private startError: string | undefined;
  private stopped = false;
  private resumeFailed = false;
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

  get lastActivity(): number {
    return this.activityAt;
  }

  get session(): string | undefined {
    return this.sessionId;
  }

  get available(): boolean {
    return this.find(this.opts.env) !== undefined;
  }

  get workingFolder(): string | undefined {
    return this.cwd;
  }

  get state(): HeadlessState {
    if (!this.proc) return "stopped";
    return this.waiters.length > 0 ? "working" : "idle";
  }

  get unavailableReason(): string | undefined {
    return this.available ? undefined : "Claude Code is not installed. Install it from claude.ai/install.sh and sign in once.";
  }

  forward(text: string): boolean {
    const sent = this.send(text, undefined);
    if (sent === true) return true;
    if (sent) this.opts.speak(sent);
    return false;
  }

  run(task: string, done: (outcome: RunOutcome) => void): string | undefined {
    const sent = this.send(task, done);
    return sent === true ? undefined : (sent ?? "Claude Code could not be started.");
  }

  private send(text: string, waiter: Waiter): true | string | undefined {
    if (this.stopped) return undefined;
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
    if (tooBroad(cwd, this.opts.env.HOME || homeDir())) {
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
    const reading = this.read(proc);
    void proc.exited
      .then((code) => Promise.race([reading, Bun.sleep(EXIT_DRAIN_MS)]).then(() => code))
      .then((code) => this.onExit(proc, code));
    return proc;
  }

  private resumeArgs(): string[] {
    if (this.sessionId) return ["--resume", this.sessionId];
    const r = this.resumeFailed ? undefined : this.opts.resume;
    if (!r || !SessionId.safeParse(r.sessionId).success) return [];
    return ["--resume", r.sessionId, ...(r.fork ? ["--fork-session"] : [])];
  }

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
        if (buf.length > 4_000_000) buf = "";
      }
    } catch {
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
    if (parsed.error && this.sessionId === undefined && this.opts.resume && !this.resumeFailed) {
      this.proc?.kill();
      return;
    }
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
