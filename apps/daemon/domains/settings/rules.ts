import { join } from "node:path";
import { RULE_MAX_CHARS, RULES_MAX, type RuleNotice, type RuleRefusal, type RulesReply } from "@agentic/contracts";
import { pathExists, readText, removeFile, writeFileAtomic } from "@agentic/kernel";

export const RULES_FILENAME = "rules.md";
const NOTICES_MAX = 4;
const SAVED_NOTICE_MS = 60_000;
const UNPRINTABLE = /[\p{Cc}\p{Zl}\p{Zp}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+/gu;

export type RuleResult = { ok: true; text: string } | { ok: false; reason: RuleRefusal };

interface Change {
  before: string | null;
  after: string;
}

interface Notice extends RuleNotice {
  at: number;
  change?: Change;
}

export interface RuleBookOptions {
  dataDir: string;
  onRemoved?: (text: string) => void;
  now?: () => number;
}

export function ruleText(raw: string): string {
  return raw.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
}

const ruleOf = (line: string): string => (line.startsWith("- ") ? ruleText(line.slice(2)) : "");
const usable = (rule: string): boolean => rule !== "" && rule.length <= RULE_MAX_CHARS;
const sameRule = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export class RuleBook {
  private readonly path: string;
  private readonly now: () => number;
  private notices: Notice[] = [];

  constructor(private readonly opts: RuleBookOptions) {
    this.path = join(opts.dataDir, RULES_FILENAME);
    this.now = opts.now ?? Date.now;
  }

  rules(): string[] {
    return this.split(this.read()).rules;
  }

  view(): RulesReply {
    const { rules, unused } = this.split(this.read());
    const oldest = this.now() - SAVED_NOTICE_MS;
    const notices = this.notices.filter((n) => n.kind !== "saved" || n.at >= oldest);
    return { rules, unused, notices: notices.map(({ id, kind, text }) => ({ id, kind, text })) };
  }

  save(raw: string): RuleResult {
    const added = this.add(raw);
    if (added.ok) this.tell({ kind: "saved", text: added.text, change: added.change });
    else if (added.reason === "failed") this.tell({ kind: "failed", text: ruleText(raw) });
    return added.ok ? { ok: true, text: added.text } : added;
  }

  ask(raw: string): RuleResult {
    const refused = this.refusal(raw);
    if (refused !== undefined) return { ok: false, reason: refused };
    const text = ruleText(raw);
    this.tell({ kind: "ask", text });
    return { ok: true, text };
  }

  answer(id: string, answer: "save" | "remove"): RuleResult {
    const notice = this.notices.find((n) => n.id === id);
    if (notice === undefined) return { ok: false, reason: "gone" };
    const done = answer === "save" ? this.accept(notice) : this.takeBack(notice);
    if (done.ok || done.reason !== "failed") this.notices = this.notices.filter((n) => n !== notice);
    return done;
  }

  edit(rule: string, raw: string | null): RuleResult {
    if (raw === null) return this.remove(rule);
    const text = ruleText(raw);
    const refused = this.refusal(raw, rule);
    if (refused !== undefined) return { ok: false, reason: refused };
    return this.replaceLine(rule, text);
  }

  private accept(notice: Notice): RuleResult {
    if (notice.kind === "saved") return { ok: true, text: notice.text };
    const added = this.add(notice.text);
    return added.ok ? { ok: true, text: added.text } : added;
  }

  private takeBack(notice: Notice): RuleResult {
    const { change, text } = notice;
    if (notice.kind !== "saved" || change === undefined) return { ok: true, text };
    let untouched: boolean;
    try {
      untouched = this.read() === change.after;
    } catch {
      return { ok: false, reason: "failed" };
    }
    if (!untouched) return this.remove(text);
    if (!this.write(change.before)) return { ok: false, reason: "failed" };
    this.opts.onRemoved?.(text);
    return { ok: true, text };
  }

  private remove(rule: string): RuleResult {
    const removed = this.replaceLine(rule, null);
    if (removed.ok) this.opts.onRemoved?.(removed.text);
    return removed;
  }

  private add(raw: string): { ok: true; text: string; change: Change } | { ok: false; reason: RuleRefusal } {
    const refused = this.refusal(raw);
    if (refused !== undefined) return { ok: false, reason: refused };
    const text = ruleText(raw);
    const before = this.read();
    const gap = before === null || before === "" || before.endsWith("\n") ? "" : "\n";
    const after = `${before ?? ""}${gap}- ${text}\n`;
    return this.write(after) ? { ok: true, text, change: { before, after } } : { ok: false, reason: "failed" };
  }

  private refusal(raw: string, instead?: string): RuleRefusal | undefined {
    const text = ruleText(raw);
    if (text === "") return "empty";
    if (text.length > RULE_MAX_CHARS) return "too_long";
    let rules: string[];
    try {
      rules = this.rules();
    } catch {
      return "failed";
    }
    if (rules.some((r) => r !== instead && sameRule(r, text))) return "duplicate";
    return instead === undefined && rules.length >= RULES_MAX ? "full" : undefined;
  }

  private replaceLine(rule: string, text: string | null): RuleResult {
    let lines: string[];
    try {
      lines = (this.read() ?? "").split("\n");
    } catch {
      return { ok: false, reason: "failed" };
    }
    const at = lines.findIndex((l) => ruleOf(l) === rule);
    if (at < 0) return { ok: false, reason: "gone" };
    lines.splice(at, 1, ...(text === null ? [] : [`- ${text}`]));
    return this.write(lines.join("\n")) ? { ok: true, text: text ?? rule } : { ok: false, reason: "failed" };
  }

  private split(content: string | null): { rules: string[]; unused: number } {
    const written = (content ?? "").split("\n").map(ruleOf).filter((r) => r !== "");
    const rules = written.filter(usable).slice(0, RULES_MAX);
    return { rules, unused: written.length - rules.length };
  }

  private tell(n: Pick<Notice, "kind" | "text" | "change">): void {
    if (!usable(n.text)) return;
    this.notices = [...this.notices, { ...n, id: crypto.randomUUID(), at: this.now() }].slice(-NOTICES_MAX);
  }

  private read(): string | null {
    if (!pathExists(this.path)) return null;
    const content = readText(this.path);
    if (content.includes("\uFFFD")) throw new Error("the rules file is not UTF-8 text");
    return content;
  }

  private write(content: string | null): boolean {
    try {
      if (content === null) removeFile(this.path);
      else writeFileAtomic(this.path, content, { mode: 0o600, temp: "fixed" });
      return true;
    } catch (err) {
      console.error("[rules] could not write the rules file:", err instanceof Error ? err.name : "non-Error thrown");
      return false;
    }
  }
}
