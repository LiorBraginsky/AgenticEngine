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
import type { AnnounceOptions } from "../voice/voice-session.js";
import { speakableSentences } from "../voice/text.js";
import type { AnnounceResult } from "./claude-code-bridge.js";
import { isCompiledModulePath } from "../connectors/examples/engine-examples-server.js";
import { APPROVE_SECRET_ENV, APPROVE_SERVER_FLAG, APPROVE_SERVER_NAME, APPROVE_SERVER_PATH, APPROVE_SOCKET_ENV, ApproveRequest, type ApproveAnswer } from "./approve-server.js";

/** How long a spoken question waits for the user's answer. */
export const APPROVAL_TIMEOUT_MS = 120_000;
/** Extra time, on top of the answer window, for saying (and re-saying) the question. */
const APPROVAL_SPEAK_BUDGET_MS = 45_000;

export type Decision = { allow: boolean; message?: string };

// ── what to say ──────────────────────────────────────────────────────

/** Longest untrusted part said aloud; anything longer is not voice-approvable. */
export const MAX_SPOKEN_DETAIL = 160;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,100}$/;
/**
 * A shell command is voice-approvable only in a small grammar where every token sounds unique:
 * lowercase words of letters and digits, joined inside a token only by "/" or "." (said "slash",
 * "dot"), and flags "-x" / "--word" said "flag x" / "double flag word"; arguments are separated by
 * the word "space". No uppercase (case is not heard: -D vs -d), no dash inside a word
 * (build-delete vs build -delete), no punctuation at a token's edge, no word that sounds like
 * the spelled punctuation or the separator, single spaces only. The spoken text is then a
 * one-to-one encoding of the command (tested by decoding it back).
 */
const COMMAND_WORD = /^[a-z0-9]+(?:[/.][a-z0-9]+)*$/;
const COMMAND_FLAG = /^(--?)([a-z0-9]+)$/;
/** A path: absolute, components of letters/digits joined by . _ - (an optional leading dot). */
const PATH_COMPONENT = /^\.?[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/;
/** Words that would sound like spelled punctuation or a flag. */
const RESERVED_WORDS = new Set(["dash", "slash", "dot", "underscore", "flag", "double", "space"]);

/**
 * Tools that may be approved by voice, and which input keys each may carry. A key's role:
 * "spoken" is said aloud verbatim; "quiet" is harmless metadata (never executed). Any other key,
 * or any other tool, is denied: the user would approve something they did not hear.
 * File tools say the path only, not the new content (accepted risk, decision log).
 */
const VOICE_TOOLS: Record<string, { spoken: "command" | "file_path" | "notebook_path"; quiet: string[]; verb: string }> = {
  Bash: { spoken: "command", quiet: ["description", "timeout"], verb: "run the command" },
  Edit: { spoken: "file_path", quiet: ["old_string", "new_string", "replace_all"], verb: "edit the file" },
  MultiEdit: { spoken: "file_path", quiet: ["edits"], verb: "edit the file" },
  Write: { spoken: "file_path", quiet: ["content"], verb: "write the file" },
  NotebookEdit: { spoken: "notebook_path", quiet: ["new_source", "cell_id", "cell_type", "edit_mode"], verb: "edit the notebook" },
};

/** Punctuation as words, so what is heard is what runs. */
const SPOKEN_PUNCTUATION: Record<string, string> = { "-": "dash", "/": "slash", ".": "dot", _: "underscore" };

/** "src/main.ts" → "src slash main dot ts". */
export function spellOut(plain: string): string {
  return plain
    .replace(/[-/._]/g, (c) => ` ${SPOKEN_PUNCTUATION[c]!} `)
    .replace(/ +/g, " ")
    .trim();
}

/** Each piece between punctuation, for the reserved-word check. */
function pieces(token: string): string[] {
  return token.split(/[-/._]+/).filter((p) => p.length > 0);
}

/** The spoken form of a command in the grammar above, or undefined if it is outside it. */
export function speakCommand(command: string): string | undefined {
  if (!/^[a-z0-9\-/. ]+$/.test(command) || command.startsWith(" ") || command.endsWith(" ") || / {2}/.test(command)) return undefined;
  const out: string[] = [];
  for (const token of command.split(" ")) {
    const flag = COMMAND_FLAG.exec(token);
    if (flag) {
      if (RESERVED_WORDS.has(flag[2]!)) return undefined;
      out.push(`${flag[1] === "--" ? "double flag" : "flag"} ${flag[2]!}`);
    } else if (COMMAND_WORD.test(token) && !pieces(token).some((p) => RESERVED_WORDS.has(p))) out.push(spellOut(token));
    else return undefined;
  }
  // The boundary between arguments is said too: "rm -rf src2" and "rm -rf src 2" must differ.
  return out.join(" space ");
}

/** True when an absolute path can be said unambiguously (spellOut). */
function speakablePath(path: string): boolean {
  const parts = path.split("/");
  if (parts[0] !== "" || parts.length < 2) return false;
  return parts.slice(1).every((c) => PATH_COMPONENT.test(c) && !pieces(c).some((p) => RESERVED_WORDS.has(p.toLowerCase())));
}

export type Question = { ok: true; text: string } | { ok: false; reason: string };

const NOT_SPEAKABLE =
  "This request can't be read aloud exactly, so the user could not approve it by voice. Only simple commands can be approved by voice: lowercase words and paths with single spaces, flags like -x or --word, no quotes, pipes, redirects, chains, uppercase or dashes inside words. Split it into such steps, or ask the user to do it themselves.";

/**
 * The question said to the user, or why it can't be asked. Only known tools whose every input
 * field is either said verbatim or harmless metadata qualify, and the spoken part must survive
 * the voice path unchanged and in one sentence. Anything else is denied, never approved unheard
 * (security review B1).
 */
export function describeRequest(toolName: string, inputJson: string, folder?: string): Question {
  const deny: Question = { ok: false, reason: NOT_SPEAKABLE };
  if (!TOOL_NAME.test(toolName)) return deny;
  const spec = VOICE_TOOLS[toolName];
  if (!spec) return deny;
  let input: unknown;
  try {
    input = JSON.parse(inputJson); // a cut (over-long) input does not parse: denied
  } catch {
    return deny;
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) return deny;
  const fields = input as Record<string, unknown>;
  for (const key of Object.keys(fields)) if (key !== spec.spoken && !spec.quiet.includes(key)) return deny;
  const raw = fields[spec.spoken];
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SPOKEN_DETAIL) return deny;
  let detail: string;
  if (spec.spoken === "command") {
    const said = speakCommand(raw);
    if (said === undefined) return deny;
    detail = said;
  } else {
    // Plain absolute paths only: no "." or ".." segments (a/../../.zshrc is not "in the project").
    if (!speakablePath(raw)) return deny;
    const base = folder === undefined ? undefined : folder.endsWith("/") ? folder : `${folder}/`;
    const inside = base !== undefined && raw.startsWith(base) && raw.length > base.length;
    const rel = inside ? raw.slice(base.length) : raw;
    // Some files that change what the agent may do or what runs next (not a complete list: file
    // content is never spoken, an accepted risk). macOS file names are case-insensitive.
    if (
      /(^|\/)(\.claude|\.git|\.mcp\.json|\.vscode|\.husky|\.ssh|\.config)(\/|$)/i.test(rel) ||
      /(^|\/)\.[a-z]*rc$/i.test(rel) ||
      /(^|\/)\.(zprofile|profile|bash_profile|bash_login|zlogin|zshenv|gitattributes)$/i.test(rel)
    ) {
      return deny;
    }
    detail = inside ? `${spellOut(rel)} in the project` : `${spellOut(raw)}, outside the project folder`;
  }
  const sentence = `Claude Code wants to ${spec.verb} ${detail}.`;
  // The voice path must say it exactly, as one sentence.
  const spoken = speakableSentences(sentence);
  if (spoken.length !== 1 || spoken[0] !== sentence) return deny;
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
  /** Runs from ask(): the question is denied by then whatever happens to its audio. */
  deadline: ReturnType<typeof setTimeout> | undefined;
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
  /** Hard cap from ask() itself, even if the question is never heard (a stalled TTS stream). */
  deadlineMs?: number;
}

/** Which Claude Code session asks: its folder (paths are said relative to it) and project name. */
export interface AskContext {
  folder?: string;
  name?: string;
}

/**
 * A project name as a short plain phrase: letters, digits and single spaces, at most 3 words and
 * 30 characters. It comes from a folder name on disk, so it can't grow into a sentence that is
 * said right before "Say yes or no".
 */
export function spokenProjectName(name: string): string {
  return name
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .slice(0, 3)
    .join(" ")
    .slice(0, 30)
    .trim();
}

/** The answer window opens this long after the question's audio ends. */
export const ANSWER_MARGIN_MS = 300;
/** How many times a question may be cut (barge-in) before it is denied. */
const MAX_CUTS = 2;

export class VoiceApprovals {
  private pending: Pending | undefined;
  private readonly timeoutMs: number;
  private readonly deadlineMs: number;

  constructor(private readonly opts: VoiceApprovalsOptions) {
    this.timeoutMs = opts.timeoutMs ?? APPROVAL_TIMEOUT_MS;
    this.deadlineMs = opts.deadlineMs ?? this.timeoutMs + APPROVAL_SPEAK_BUDGET_MS;
  }

  get waiting(): boolean {
    return this.pending !== undefined;
  }

  /** Asks the user aloud. Resolves with their answer, or a deny. `signal`: the asker went away. */
  ask(toolName: string, inputJson: string, signal?: AbortSignal, from?: AskContext): Promise<Decision> {
    if (this.pending) return Promise.resolve({ allow: false, message: "Another permission question is still waiting for the user. Try again in a minute." });
    const q = describeRequest(toolName, inputJson, from?.folder ?? this.opts.folder?.());
    if (!q.ok) return Promise.resolve({ allow: false, message: q.reason });
    if (signal?.aborted) return Promise.resolve({ allow: false, message: "The request was withdrawn." });
    // With several projects at work, say which one asks (spec engine-master-agent).
    const project = from?.name ? spokenProjectName(from.name) : "";
    return new Promise((resolve) => {
      const p: Pending = { resolve, question: `${project ? `Project ${project}. ` : ""}${q.text} Say yes or no.`, armedAt: undefined, timer: undefined, deadline: undefined, cuts: 0, reasked: false };
      this.pending = p;
      p.deadline = setTimeout(() => this.finish(p, { allow: false, message: "No answer in time; not approved." }), this.deadlineMs);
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
    if (p.armedAt === undefined) return true; // talking over the question: barge-in cuts it, it is said again
    if (startedAt < p.armedAt) {
      // Began before the question had been heard: not an answer. Ask again (bounded like cuts).
      if (++p.cuts > MAX_CUTS) this.finish(p, { allow: false, message: "No answer after the question was heard; not approved." });
      else this.say(p, p.question);
      return true;
    }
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
        // A margin for audio still buffered on the client and for VAD noticing speech late.
        p.armedAt = at + ANSWER_MARGIN_MS;
        p.timer = setTimeout(() => this.finish(p, { allow: false, message: "The user did not answer in time." }), this.timeoutMs);
      },
    });
    if (!said.spoken) this.finish(p, { allow: false, message: "Engine voice is off, so nobody could approve this." });
  }

  private finish(p: Pending, d: Decision): void {
    if (this.pending !== p) return;
    this.pending = undefined;
    if (p.timer) clearTimeout(p.timer);
    if (p.deadline) clearTimeout(p.deadline);
    p.resolve(d);
  }
}

/**
 * Wraps the speech of Claude's own words: while a question waits for the user's answer, nothing
 * Claude says is spoken (the model must not talk right before the user's "yes").
 */
export function quietWhileAsking(approvals: { readonly waiting: boolean }, speak: (text: string) => AnnounceResult): (text: string) => AnnounceResult {
  return (text) => (approvals.waiting ? { spoken: false, reason: "Engine is asking the user a question" } : speak(text));
}

// ── the socket ───────────────────────────────────────────────────────

export interface ApprovalHostOptions {
  dataDir: string;
  /** `session`: the key the asking Claude Code was started with (writeApproveMcpConfig), if any. */
  ask: (toolName: string, inputJson: string, signal: AbortSignal, session?: string) => Promise<Decision>;
}

/** A session key: also part of a file name. */
const SESSION_KEY = /^[a-z0-9-]{1,40}$/;

interface Conn {
  buf: string;
  /** Aborted when the engine_approve connection closes (Claude Code went away). */
  gone: AbortController;
}

/** The Unix socket the engine_approve server talks to. Started lazily, once. */
export class ApprovalHost {
  readonly secret = randomBytes(24).toString("hex");
  readonly socketPath: string;
  /**
   * One secret per Claude Code session (spec engine-master-agent): the secret a request carries
   * says which session asks, so the question names the right project and its folder.
   */
  private readonly sessionSecrets = new Map<string, string>();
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

  /** The secret for one session key (made once per key and daemon run). */
  secretFor(session: string): string {
    if (!SESSION_KEY.test(session)) throw new Error("bad session key");
    let s = this.sessionSecrets.get(session);
    if (!s) {
      s = randomBytes(24).toString("hex");
      this.sessionSecrets.set(session, s);
    }
    return s;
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
    const same = (secret: string): boolean => {
      const b = Buffer.from(secret);
      return a.length === b.length && timingSafeEqual(a, b);
    };
    let session: string | undefined;
    if (!same(this.secret)) {
      session = [...this.sessionSecrets].find(([, sec]) => same(sec))?.[0];
      if (session === undefined) return undefined;
    }
    const d = await this.opts.ask(req.tool_name, req.input, signal, session);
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
export function writeApproveMcpConfig(host: ApprovalHost, execPath: string = process.execPath, session?: string): string | undefined {
  if (!host.start()) return undefined;
  let secret = host.secret;
  let file = join(host.socketPath, "..", "cc-approve-mcp.json");
  if (session !== undefined) {
    try {
      secret = host.secretFor(session);
    } catch {
      return undefined;
    }
    file = join(host.socketPath, "..", `cc-approve-mcp-${session}.json`);
  }
  const config = {
    mcpServers: {
      [APPROVE_SERVER_NAME]: {
        command: execPath,
        args: approveServerArgs(),
        env: { [APPROVE_SOCKET_ENV]: host.socketPath, [APPROVE_SECRET_ENV]: secret },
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
