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
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, listenUnix, removeSocketFile, type UnixListener } from "@agentic/kernel";
import { type AnnounceOptions, type AnnounceResult, speakableSentences } from "../voice/index.js";
import { isCompiledModulePath } from "../connectors/index.js";
import { APPROVE_SECRET_ENV, APPROVE_SERVER_FLAG, APPROVE_SERVER_NAME, APPROVE_SERVER_PATH, APPROVE_SOCKET_ENV, ApproveRequest, type ApproveAnswer } from "./approve-server.js";

export const APPROVAL_TIMEOUT_MS = 120_000;
const APPROVAL_SPEAK_BUDGET_MS = 45_000;

export type Decision = { allow: boolean; message?: string };

export const MAX_SPOKEN_DETAIL = 160;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,100}$/;
const COMMAND_WORD = /^[a-z0-9]+(?:[/.][a-z0-9]+)*$/;
const COMMAND_FLAG = /^(--?)([a-z0-9]+)$/;
const PATH_COMPONENT = /^\.?[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/;
const RESERVED_WORDS = new Set(["dash", "slash", "dot", "underscore", "flag", "double", "space"]);

const VOICE_TOOLS: Record<string, { spoken: "command" | "file_path" | "notebook_path"; quiet: string[]; verb: string }> = {
  Bash: { spoken: "command", quiet: ["description", "timeout"], verb: "run the command" },
  Edit: { spoken: "file_path", quiet: ["old_string", "new_string", "replace_all"], verb: "edit the file" },
  MultiEdit: { spoken: "file_path", quiet: ["edits"], verb: "edit the file" },
  Write: { spoken: "file_path", quiet: ["content"], verb: "write the file" },
  NotebookEdit: { spoken: "notebook_path", quiet: ["new_source", "cell_id", "cell_type", "edit_mode"], verb: "edit the notebook" },
};

const SPOKEN_PUNCTUATION: Record<string, string> = { "-": "dash", "/": "slash", ".": "dot", _: "underscore" };

export function spellOut(plain: string): string {
  return plain
    .replace(/[-/._]/g, (c) => ` ${SPOKEN_PUNCTUATION[c]!} `)
    .replace(/ +/g, " ")
    .trim();
}

function pieces(token: string): string[] {
  return token.split(/[-/._]+/).filter((p) => p.length > 0);
}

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
  return out.join(" space ");
}

function speakablePath(path: string): boolean {
  const parts = path.split("/");
  if (parts[0] !== "" || parts.length < 2) return false;
  return parts.slice(1).every((c) => PATH_COMPONENT.test(c) && !pieces(c).some((p) => RESERVED_WORDS.has(p.toLowerCase())));
}

export type Question = { ok: true; text: string } | { ok: false; reason: string };

const NOT_SPEAKABLE =
  "This request can't be read aloud exactly, so the user could not approve it by voice. Only simple commands can be approved by voice: lowercase words and paths with single spaces, flags like -x or --word, no quotes, pipes, redirects, chains, uppercase or dashes inside words. Split it into such steps, or ask the user to do it themselves.";

export function describeRequest(toolName: string, inputJson: string, folder?: string): Question {
  const deny: Question = { ok: false, reason: NOT_SPEAKABLE };
  if (!TOOL_NAME.test(toolName)) return deny;
  const spec = VOICE_TOOLS[toolName];
  if (!spec) return deny;
  let input: unknown;
  try {
    input = JSON.parse(inputJson);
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
    if (!speakablePath(raw)) return deny;
    const base = folder === undefined ? undefined : folder.endsWith("/") ? folder : `${folder}/`;
    const inside = base !== undefined && raw.startsWith(base) && raw.length > base.length;
    const rel = inside ? raw.slice(base.length) : raw;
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
  const spoken = speakableSentences(sentence);
  if (spoken.length !== 1 || spoken[0] !== sentence) return deny;
  return { ok: true, text: sentence };
}

const YES = new Set(["yes", "yeah", "yep", "yup", "sure", "ok", "okay", "allow", "approve", "approved", "так", "ага", "добре", "давай", "дозволяю", "можна", "да", "конечно", "можно", "разрешаю"]);
const NO = new Set(["no", "nope", "nah", "stop", "cancel", "deny", "don't", "dont", "ні", "нє", "не", "стоп", "скасуй", "відміна", "заборони", "нет", "отмена", "запрещаю"]);
const FILLER = new Set(["please", "go", "ahead", "do", "it", "fine", "sure", "будь", "ласка", "роби", "вперед", "пожалуйста", "делай"]);

export type YesNo = "yes" | "no" | "unclear";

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

interface Pending {
  resolve: (d: Decision) => void;
  question: string;
  armedAt: number | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  deadline: ReturnType<typeof setTimeout> | undefined;
  cuts: number;
  reasked: boolean;
}

export interface VoiceApprovalsOptions {
  speak: (text: string, opts: AnnounceOptions) => AnnounceResult;
  folder?: () => string | undefined;
  timeoutMs?: number;
  deadlineMs?: number;
}

export interface AskContext {
  folder?: string;
  name?: string;
}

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

export const ANSWER_MARGIN_MS = 300;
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

  ask(toolName: string, inputJson: string, signal?: AbortSignal, from?: AskContext): Promise<Decision> {
    if (this.pending) return Promise.resolve({ allow: false, message: "Another permission question is still waiting for the user. Try again in a minute." });
    const q = describeRequest(toolName, inputJson, from?.folder ?? this.opts.folder?.());
    if (!q.ok) return Promise.resolve({ allow: false, message: q.reason });
    if (signal?.aborted) return Promise.resolve({ allow: false, message: "The request was withdrawn." });
    const project = from?.name ? spokenProjectName(from.name) : "";
    return new Promise((resolve) => {
      const p: Pending = { resolve, question: `${project ? `Project ${project}. ` : ""}${q.text} Say yes or no.`, armedAt: undefined, timer: undefined, deadline: undefined, cuts: 0, reasked: false };
      this.pending = p;
      p.deadline = setTimeout(() => this.finish(p, { allow: false, message: "No answer in time; not approved." }), this.deadlineMs);
      signal?.addEventListener("abort", () => this.finish(p, { allow: false, message: "The request was withdrawn." }), { once: true });
      this.say(p, p.question);
    });
  }

  answer(text: string, startedAt: number): boolean {
    const p = this.pending;
    if (!p) return false;
    if (p.armedAt === undefined) return true;
    if (startedAt < p.armedAt) {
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

  cancel(): void {
    if (this.pending) this.finish(this.pending, { allow: false, message: "Engine stopped." });
  }

  private say(p: Pending, text: string): void {
    p.armedAt = undefined;
    if (p.timer) clearTimeout(p.timer);
    p.timer = undefined;
    const said = this.opts.speak(text, {
      exclusive: true,
      onHeard: (at) => {
        if (this.pending !== p) return;
        if (at === undefined) {
          if (++p.cuts > MAX_CUTS) this.finish(p, { allow: false, message: "The question kept being interrupted; not approved." });
          else this.say(p, p.question);
          return;
        }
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

export function quietWhileAsking(approvals: { readonly waiting: boolean }, speak: (text: string) => AnnounceResult): (text: string) => AnnounceResult {
  return (text) => (approvals.waiting ? { spoken: false, reason: "Engine is asking the user a question" } : speak(text));
}

export interface ApprovalHostOptions {
  dataDir: string;
  ask: (toolName: string, inputJson: string, signal: AbortSignal, session?: string) => Promise<Decision>;
}

const SESSION_KEY = /^[a-z0-9-]{1,40}$/;

interface Conn {
  buf: string;
  gone: AbortController;
}

export class ApprovalHost {
  readonly secret = randomBytes(24).toString("hex");
  readonly socketPath: string;
  private readonly sessionSecrets = new Map<string, string>();
  private listener: UnixListener | undefined;

  constructor(private readonly opts: ApprovalHostOptions) {
    this.socketPath = join(opts.dataDir, "run", `cc-approve-${process.pid}.sock`);
  }

  start(): boolean {
    if (this.listener) return true;
    try {
      const dir = join(this.opts.dataDir, "run");
      ensureDir(dir, { mode: 0o700, enforceMode: true });
      this.listener = listenUnix<Conn>(
        this.socketPath,
        {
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
              .catch(() => undefined)
              .finally(() => sock.end());
          },
        },
        { mode: 0o600 },
      );
      return true;
    } catch (err) {
      console.error("[claude-code] approval socket failed:", (err as Error).message);
      this.listener = undefined;
      return false;
    }
  }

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
      removeSocketFile(this.socketPath);
    } catch {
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

export function approveServerArgs(selfPath: string = APPROVE_SERVER_PATH): string[] {
  return isCompiledModulePath(selfPath) ? [APPROVE_SERVER_FLAG] : [selfPath];
}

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
