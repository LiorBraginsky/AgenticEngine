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
import type { AnnounceResult } from "./claude-code-bridge.js";
import { isCompiledModulePath } from "../connectors/examples/engine-examples-server.js";
import { APPROVE_SECRET_ENV, APPROVE_SERVER_FLAG, APPROVE_SERVER_NAME, APPROVE_SERVER_PATH, APPROVE_SOCKET_ENV, ApproveRequest, type ApproveAnswer } from "./approve-server.js";

/** How long a spoken question waits for the user's answer. */
export const APPROVAL_TIMEOUT_MS = 120_000;
/** Longest summary said aloud. */
const MAX_SUMMARY = 160;

export type Decision = { allow: boolean; message?: string };

// ── what to say ──────────────────────────────────────────────────────

const Field = z.string().max(4000);
const InputShape = z
  .object({ command: Field.optional(), file_path: Field.optional(), path: Field.optional(), url: Field.optional(), description: Field.optional() })
  .passthrough();

function clip(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > MAX_SUMMARY ? `${one.slice(0, MAX_SUMMARY - 1)}…` : one;
}

/** A short spoken description of a tool call. The input is untrusted JSON text. */
export function summarizeRequest(toolName: string, inputJson: string): string {
  let input: z.infer<typeof InputShape> = {};
  try {
    const parsed = InputShape.safeParse(JSON.parse(inputJson));
    if (parsed.success) input = parsed.data;
  } catch {
    // unreadable input: the tool name alone
  }
  const tool = clip(toolName.startsWith("mcp__") ? toolName.split("__").slice(1).join(" ") : toolName);
  if (input.command) return `run a command: ${clip(input.command)}`;
  const file = input.file_path ?? input.path;
  if (file) return `use ${tool} on ${clip(file.split("/").slice(-2).join("/"))}`;
  if (input.url) return `use ${tool} on ${clip(input.url)}`;
  return `use ${tool}`;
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
  timer: ReturnType<typeof setTimeout>;
  reasked: boolean;
}

export interface VoiceApprovalsOptions {
  /** Says text aloud (VoiceHub.announce). */
  speak: (text: string) => AnnounceResult;
  timeoutMs?: number;
}

export class VoiceApprovals {
  private pending: Pending | undefined;
  private readonly timeoutMs: number;

  constructor(private readonly opts: VoiceApprovalsOptions) {
    this.timeoutMs = opts.timeoutMs ?? APPROVAL_TIMEOUT_MS;
  }

  get waiting(): boolean {
    return this.pending !== undefined;
  }

  /** Asks the user aloud. Resolves with their answer, or a deny. */
  ask(toolName: string, inputJson: string): Promise<Decision> {
    if (this.pending) return Promise.resolve({ allow: false, message: "Another permission question is still waiting for the user." });
    const said = this.opts.speak(`Claude Code wants to ${summarizeRequest(toolName, inputJson)}. Say yes or no.`);
    if (!said.spoken) return Promise.resolve({ allow: false, message: "Engine voice is off, so nobody could approve this." });
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish({ allow: false, message: "The user did not answer in time." }), this.timeoutMs);
      this.pending = { resolve, timer, reasked: false };
    });
  }

  /**
   * A spoken turn while a question waits is its answer, never a message to Claude.
   * Returns false when no question waits (the turn goes to Claude Code as usual).
   */
  answer(text: string): boolean {
    const p = this.pending;
    if (!p) return false;
    const yn = parseYesNo(text);
    if (yn === "yes") this.finish({ allow: true });
    else if (yn === "no") this.finish({ allow: false, message: "The user said no." });
    else if (!p.reasked) {
      p.reasked = true;
      this.opts.speak("Sorry, please say yes or no.");
    } else this.finish({ allow: false, message: "The user's answer was not a clear yes." });
    return true;
  }

  /** Daemon stop or session end: anything waiting is denied. */
  cancel(): void {
    this.finish({ allow: false, message: "Engine stopped." });
  }

  private finish(d: Decision): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    clearTimeout(p.timer);
    p.resolve(d);
  }
}

// ── the socket ───────────────────────────────────────────────────────

export interface ApprovalHostOptions {
  dataDir: string;
  ask: (toolName: string, inputJson: string) => Promise<Decision>;
}

interface Conn {
  buf: string;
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
            sock.data = { buf: "" };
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
            void this.handle(line).then((answer) => {
              if (answer) sock.write(JSON.stringify(answer) + "\n");
              sock.end();
            });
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

  private async handle(line: string): Promise<ApproveAnswer | undefined> {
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
    const d = await this.opts.ask(req.tool_name, req.input);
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
