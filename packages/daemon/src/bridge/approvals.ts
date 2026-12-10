/**
 * Voice approvals for headless Claude Code (spec claude-code-voice-approvals).
 *
 * ApprovalHost: a Unix socket in the 0700 data dir (not a network listener) that the
 * engine_approve MCP server (approve-server.ts) connects to, one line per permission prompt,
 * checked against a per-run secret. VoiceApprovals: says the request aloud and takes the user's
 * very next spoken turn as the answer: yes allows, no denies, anything else is asked once more
 * and then denied. No answer in time, voice off or a second prompt while one waits: deny.
 * The model can never answer: only a spoken user turn reaches `answer`.
 *
 * Privacy: no tool input or spoken text is logged.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AnnounceOptions } from "../voice/voice-session.js";
import { speakableSentences } from "../voice/text.js";
import type { AnnounceResult } from "./claude-code-bridge.js";
import { isCompiledModulePath } from "../connectors/examples/engine-examples-server.js";
import { APPROVE_SECRET_ENV, APPROVE_SERVER_FLAG, APPROVE_SERVER_NAME, APPROVE_SERVER_PATH, APPROVE_SOCKET_ENV, ApproveRequest, type ApproveAnswer } from "./approve-server.js";

/** How long a spoken question waits for the user's answer. */
export const APPROVAL_TIMEOUT_MS = 120_000;

export type Decision = { allow: boolean; message?: string };

// ── what to say ──────────────────────────────────────────────────────

const Field = z.string().max(4000);
const InputShape = z.object({ command: Field.optional(), file_path: Field.optional(), path: Field.optional(), url: Field.optional() }).passthrough();
/** Longest untrusted part said aloud; anything longer is not voice-approvable. */
export const MAX_SPOKEN_DETAIL = 160;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,100}$/;
/** Characters that speech keeps verbatim. Anything else (| ; & > $ ` URLs…) can't be voice-approved. */
const PLAIN = /^[\p{L}\p{N} \-/.=:,@+%'"]+$/u;

export type Question = { ok: true; text: string } | { ok: false; reason: string };

const NOT_SPEAKABLE =
  "This request can't be read aloud exactly, so the user could not approve it by voice. Split it into simple steps (one plain command, no pipes, redirects or chains), or ask the user to do it themselves.";

/**
 * The question said to the user, or why it can't be asked. Untrusted parts (tool name, command,
 * path) must be spoken verbatim and in one piece: if speech would drop, change or split any of
 * it, the request is denied rather than approved unheard (security review B1).
 */
export function describeRequest(toolName: string, inputJson: string, folder?: string): Question {
  if (!TOOL_NAME.test(toolName)) return { ok: false, reason: NOT_SPEAKABLE };
  let input: z.infer<typeof InputShape> = {};
  try {
    const parsed = InputShape.safeParse(JSON.parse(inputJson));
    if (parsed.success) input = parsed.data;
  } catch {
    // unreadable input: the tool name alone
  }
  const tool = (toolName.startsWith("mcp__") ? toolName.split("__").slice(1).join(" ") : toolName).replace(/_/g, " ");
  let detail = "";
  if (input.command !== undefined) detail = `the command ${input.command}`;
  else if (input.file_path !== undefined || input.path !== undefined) {
    const file = (input.file_path ?? input.path)!;
    const inside = folder !== undefined && file.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
    detail = inside ? `the file ${file.slice(folder!.length).replace(/^\/+/, "")} in the project` : `the file ${file}, outside the project folder`;
  } else if (input.url !== undefined) detail = `the address ${input.url}`;
  const plain = detail.replace(/\s+/g, " ").trim();
  if (plain.length > MAX_SPOKEN_DETAIL || (plain && !PLAIN.test(plain))) return { ok: false, reason: NOT_SPEAKABLE };
  const sentence = `Claude Code wants to use ${tool}${plain ? `, with ${plain}` : ""}.`;
  // The voice path must say it exactly, as one sentence.
  const spoken = speakableSentences(sentence);
  if (spoken.length !== 1 || spoken[0] !== sentence) return { ok: false, reason: NOT_SPEAKABLE };
  return { ok: true, text: sentence };
}

// ── what the user said ───────────────────────────────────────────────

const YES = new Set(["yes", "yeah", "yep", "yup", "sure", "ok", "okay", "allow", "approve", "approved", "так", "ага", "добре", "давай", "дозволяю", "можна", "да", "конечно", "можно", "разрешаю"]);
const NO = new Set(["no", "nope", "nah", "stop", "cancel", "deny", "don't", "dont", "ні", "нє", "не", "стоп", "скасуй", "відміна", "заборони", "нет", "отмена", "запрещаю"]);
/** Words that may sit around a yes without changing it. */
const FILLER = new Set(["please", "go", "ahead", "do", "it", "fine", "sure", "будь", "ласка", "роби", "вперед", "пожалуйста", "делай"]);

export type YesNo = "yes" | "no" | "unclear";

/**
 * Yes only when the whole short utterance is a yes (so "yes, but first…" is not a yes); no when
 * any no-word is there and no yes-word. Recognition errors fail toward asking again or denying.
 */
export function parseYesNo(text: string): YesNo {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length === 0) return "unclear";
  const hasYes = words.some((w) => YES.has(w));
  const hasNo = words.some((w) => NO.has(w));
  if (hasNo && !hasYes) return "no";
  if (hasYes && !hasNo && words.length <= 6 && words.every((w) => YES.has(w) || FILLER.has(w))) return "yes";
  return "unclear";
}

// ── the voice side ───────────────────────────────────────────────────

interface Pending {
  resolve: (d: Decision) => void;
  question: string;
  /** When the question finished playing; undefined while it is still being said. */
  armedAt: number | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Times the question (or "please say yes or no") was cut before it was heard. */
  cuts: number;
  reasked: boolean;
}

export interface VoiceApprovalsOptions {
  /** Says text aloud, alone (VoiceHub.announce with exclusive + onHeard). */
  speak: (text: string, opts: AnnounceOptions) => AnnounceResult;
  /** The headless run's folder, to say paths relative to it. */
  folder?: () => string | undefined;
  timeoutMs?: number;
}

/** How many times a question may be cut (barge-in) before it is denied. */
const MAX_CUTS = 2;

export class VoiceApprovals {
  private pending: Pending | undefined;
  private readonly timeoutMs: number;

  constructor(private readonly opts: VoiceApprovalsOptions) {
    this.timeoutMs = opts.timeoutMs ?? APPROVAL_TIMEOUT_MS;
  }

  get waiting(): boolean {
    return this.pending !== undefined;
  }

  /** Asks the user aloud. Resolves with their answer, or a deny. `signal`: the asker went away. */
  ask(toolName: string, inputJson: string, signal?: AbortSignal): Promise<Decision> {
    if (this.pending) return Promise.resolve({ allow: false, message: "Another permission question is still waiting for the user." });
    const q = describeRequest(toolName, inputJson, this.opts.folder?.());
    if (!q.ok) return Promise.resolve({ allow: false, message: q.reason });
    return new Promise((resolve) => {
      const p: Pending = { resolve, question: `${q.text} Say yes or no.`, armedAt: undefined, timer: undefined, cuts: 0, reasked: false };
      this.pending = p;
      signal?.addEventListener("abort", () => this.finish(p, { allow: false, message: "The request was withdrawn." }), { once: true });
      this.say(p, p.question);
    });
  }

  /**
   * A spoken Claude Code turn while a question waits. Only a turn the user began after the
   * question finished playing is an answer; any other turn is swallowed (never sent to Claude),
   * so "yes" said over Claude's narration or over the question can't approve anything.
   * Returns false when no question waits (the turn goes to Claude Code as usual).
   */
  answer(text: string, startedAt: number): boolean {
    const p = this.pending;
    if (!p) return false;
    if (p.armedAt === undefined || startedAt < p.armedAt) return true;
    const yn = parseYesNo(text);
    if (yn === "yes") this.finish(p, { allow: true });
    else if (yn === "no") this.finish(p, { allow: false, message: "The user said no." });
    else if (!p.reasked) {
      p.reasked = true;
      this.say(p, "Sorry, please say yes or no.");
    } else this.finish(p, { allow: false, message: "The user's answer was not a clear yes." });
    return true;
  }

  /** Daemon stop or session end: anything waiting is denied. */
  cancel(): void {
    if (this.pending) this.finish(this.pending, { allow: false, message: "Engine stopped." });
  }

  /** Says text alone; arms the answer window once it has been heard in full. */
  private say(p: Pending, text: string): void {
    p.armedAt = undefined;
    if (p.timer) clearTimeout(p.timer);
    p.timer = undefined;
    const said = this.opts.speak(text, {
      exclusive: true,
      onHeard: (at) => {
        if (this.pending !== p) return;
        if (at === undefined) {
          // Cut (the user talked over it): say it again, a couple of times at most.
          if (++p.cuts > MAX_CUTS) this.finish(p, { allow: false, message: "The question kept being interrupted; not approved." });
          else this.say(p, p.question);
          return;
        }
        p.armedAt = at;
        p.timer = setTimeout(() => this.finish(p, { allow: false, message: "The user did not answer in time." }), this.timeoutMs);
      },
    });
    if (!said.spoken) this.finish(p, { allow: false, message: "Engine voice is off, so nobody could approve this." });
  }

  private finish(p: Pending, d: Decision): void {
    if (this.pending !== p) return;
    this.pending = undefined;
    if (p.timer) clearTimeout(p.timer);
    p.resolve(d);
  }
}

// ── the socket ───────────────────────────────────────────────────────

export interface ApprovalHostOptions {
  dataDir: string;
  ask: (toolName: string, inputJson: string, signal: AbortSignal) => Promise<Decision>;
}

interface Conn {
  buf: string;
  /** Aborted when the engine_approve connection closes (Claude Code went away). */
  gone: AbortController;
}

/** The Unix socket the engine_approve server talks to. Started lazily, once. */
export class ApprovalHost {
  readonly secret = randomBytes(24).toString("hex");
  readonly socketPath: string;
  private listener: { stop(closeActiveConnections?: boolean): void } | undefined;

  constructor(private readonly opts: ApprovalHostOptions) {
    // Short name: macOS caps a socket path at 104 bytes.
    this.socketPath = join(opts.dataDir, "run", `cc-approve-${process.pid}.sock`);
  }

  /** Listens if not yet. false: the socket could not be created (approvals then deny). */
  start(): boolean {
    if (this.listener) return true;
    try {
      const dir = join(this.opts.dataDir, "run");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      if (existsSync(this.socketPath)) unlinkSync(this.socketPath);
      this.listener = Bun.listen<Conn>({
        unix: this.socketPath,
        socket: {
          open: (sock) => {
            sock.data = { buf: "", gone: new AbortController() };
          },
          close: (sock) => {
            sock.data.gone.abort();
          },
          data: (sock, chunk) => {
            sock.data.buf += chunk.toString();
            const nl = sock.data.buf.indexOf("\n");
            if (nl < 0) {
              if (sock.data.buf.length > 20_000) sock.end();
              return;
            }
            const line = sock.data.buf.slice(0, nl);
            sock.data.buf = "";
            void this.handle(line, sock.data.gone.signal)
              .then((answer) => {
                if (answer) sock.write(JSON.stringify(answer) + "\n");
              })
              .catch(() => undefined) // a failed ask is a deny: the client reads a closed socket as one
              .finally(() => sock.end());
          },
        },
      });
      chmodSync(this.socketPath, 0o600);
      return true;
    } catch (err) {
      console.error("[claude-code] approval socket failed:", (err as Error).message);
      this.listener = undefined;
      return false;
    }
  }

  stop(): void {
    this.listener?.stop(true);
    this.listener = undefined;
    try {
      if (existsSync(this.socketPath)) unlinkSync(this.socketPath);
    } catch {
      // already gone
    }
  }

  private async handle(line: string, signal: AbortSignal): Promise<ApproveAnswer | undefined> {
    let req: ApproveRequest;
    try {
      const parsed = ApproveRequest.safeParse(JSON.parse(line));
      if (!parsed.success) return undefined;
      req = parsed.data;
    } catch {
      return undefined;
    }
    const a = Buffer.from(req.secret);
    const b = Buffer.from(this.secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
    const d = await this.opts.ask(req.tool_name, req.input, signal);
    return { id: req.id, allow: d.allow, ...(d.message ? { message: d.message.slice(0, 500) } : {}) };
  }
}

/** Args for `process.execPath` that start engine_approve: `bun <file>` from source; the compiled
 *  daemon re-runs itself with APPROVE_SERVER_FLAG. */
export function approveServerArgs(selfPath: string = APPROVE_SERVER_PATH): string[] {
  return isCompiledModulePath(selfPath) ? [APPROVE_SERVER_FLAG] : [selfPath];
}

/**
 * Writes the `--mcp-config` file (0600, beside the socket) that makes Claude Code start
 * engine_approve, and returns its path. undefined: approvals are not available (the caller then
 * runs Claude Code with `--permission-prompts none`, which denies instead of asking).
 */
export function writeApproveMcpConfig(host: ApprovalHost, execPath: string = process.execPath): string | undefined {
  if (!host.start()) return undefined;
  const file = join(host.socketPath, "..", "cc-approve-mcp.json");
  const config = {
    mcpServers: {
      [APPROVE_SERVER_NAME]: {
        command: execPath,
        args: approveServerArgs(),
        env: { [APPROVE_SOCKET_ENV]: host.socketPath, [APPROVE_SECRET_ENV]: host.secret },
      },
    },
  };
  try {
    writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
  } catch (err) {
    console.error("[claude-code] approval config failed:", (err as Error).message);
    return undefined;
  }
}
