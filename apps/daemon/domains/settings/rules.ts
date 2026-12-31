import { join } from "node:path";
import { RULE_MAX_CHARS, RULES_MAX_CHARS, type RuleNote, type RuleRefusal, type RulesReply } from "@agentic/contracts";
import { pathExists, readText, removeFile, writeFileAtomic } from "@agentic/kernel";

export const RULES_FILENAME = "rules.md";
const NOTICES_MAX = 4;
const SAVED_NOTICE_MS = 60_000;
const UNPRINTABLE = String.raw`[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF\uFFFD]`;
const IN_A_RULE = new RegExp(`${UNPRINTABLE}+`, "gu");
const IN_THE_TEXT = new RegExp(`(?:(?![\\n\\t])${UNPRINTABLE})+`, "gu");
const LINE_BREAK = /\r\n|[\r\v\f\u0085\u2028\u2029]/g;
const LINES = /[^\n\r\v\f\u0085\u2028\u2029]*(?:\r\n|[\n\r\v\f\u0085\u2028\u2029])|[^\n\r\v\f\u0085\u2028\u2029]+$/g;

export type RuleResult = { ok: true; text: string } | { ok: false; reason: RuleRefusal };

export type RuleEdit = { ok: true } | { ok: false; reason: RuleRefusal };

interface Change {
  before: string | null;
  after: string;
}

interface Notice extends RuleNote {
  at: number;
  change?: Change;
}

export interface RuleBookOptions {
  dataDir: string;
  onRemoved?: (text: string) => void;
  now?: () => number;
}

export function ruleText(raw: string): string {
  return raw.replace(IN_A_RULE, " ").replace(/\s+/g, " ").trim();
}

const textOf = (raw: string): string => raw.replace(/^\uFEFF/, "").replace(LINE_BREAK, "\n").replace(IN_THE_TEXT, " ");
const linesOf = (raw: string): string[] => raw.match(LINES) ?? [];
const bare = (line: string): string => ruleText(line.replace(/^\s*- /, ""));
const usable = (rule: string): boolean => rule !== "" && rule.length <= RULE_MAX_CHARS;
const sameRule = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const listed = (text: string): string[] => text.split("\n").filter((l) => l.startsWith("- ")).map(bare).filter(usable);

const withLine = (text: string, rule: string): string => `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}- ${rule}\n`;

function wholeLinesThatFit(text: string): string {
  return text.length <= RULES_MAX_CHARS ? text : text.slice(0, Math.max(0, text.lastIndexOf("\n", RULES_MAX_CHARS)));
}

function toldLine(lines: readonly string[], rule: string, { before }: Change): number {
  const [above, here] = [linesOf(before ?? ""), lines].map((ls) => ls.map(bare)) as [string[], string[]];
  let best = { at: -1, score: -1 };
  for (const [at, line] of here.entries()) {
    if (line !== rule) continue;
    let same = 0;
    while (same < Math.min(at, above.length) && above.at(-1 - same) === here[at - 1 - same]) same++;
    const fromTheTop = same === at && at === above.length;
    const score = 4 * same + (fromTheTop ? 2 : 0) + (lines[at]?.startsWith("- ") === true ? 1 : 0);
    if (score > best.score) best = { at, score };
  }
  return best.at;
}

export class RuleBook {
  private readonly path: string;
  private readonly now: () => number;
  private notices: Notice[] = [];

  constructor(private readonly opts: RuleBookOptions) {
    this.path = join(opts.dataDir, RULES_FILENAME);
    this.now = opts.now ?? Date.now;
  }

  text(): string {
    const used = wholeLinesThatFit(this.current());
    return used.trim() === "" ? "" : used;
  }

  view(): RulesReply {
    const text = this.current();
    const oldest = this.now() - SAVED_NOTICE_MS;
    const notices = this.notices.filter((n) => n.kind !== "saved" || n.at >= oldest);
    return { text, unused: text.length - wholeLinesThatFit(text).length, notices: notices.map(({ id, kind, text }) => ({ id, kind, text })) };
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

  edit(before: string, raw: string): RuleEdit {
    const text = textOf(raw);
    if (text.length > RULES_MAX_CHARS) return { ok: false, reason: "too_long" };
    let current: string;
    try {
      current = this.current();
    } catch {
      return { ok: false, reason: "failed" };
    }
    if (current === text) return { ok: true };
    if (current !== before) return { ok: false, reason: "changed" };
    if (!this.write(text)) return { ok: false, reason: "failed" };
    const kept = new Set(text.split("\n").map((l) => bare(l).toLowerCase()));
    for (const rule of listed(current)) if (!kept.has(rule.toLowerCase())) this.opts.onRemoved?.(rule);
    return { ok: true };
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
    if (!untouched) return this.remove(text, change);
    if (!this.write(change.before)) return { ok: false, reason: "failed" };
    this.opts.onRemoved?.(text);
    return { ok: true, text };
  }

  private remove(rule: string, change: Change): RuleResult {
    let lines: string[];
    try {
      lines = linesOf(this.read() ?? "");
    } catch {
      return { ok: false, reason: "failed" };
    }
    const at = toldLine(lines, rule, change);
    if (at < 0) return { ok: false, reason: "gone" };
    if (!this.write(lines.toSpliced(at, 1).join(""))) return { ok: false, reason: "failed" };
    this.opts.onRemoved?.(rule);
    return { ok: true, text: rule };
  }

  private add(raw: string): { ok: true; text: string; change: Change } | { ok: false; reason: RuleRefusal } {
    const refused = this.refusal(raw);
    if (refused !== undefined) return { ok: false, reason: refused };
    const text = ruleText(raw);
    const before = this.read();
    const after = withLine(before ?? "", text);
    return this.write(after) ? { ok: true, text, change: { before, after } } : { ok: false, reason: "failed" };
  }

  private refusal(raw: string): RuleRefusal | undefined {
    const text = ruleText(raw);
    if (text === "") return "empty";
    if (text.length > RULE_MAX_CHARS) return "too_long";
    let current: string;
    try {
      current = this.current();
    } catch {
      return "failed";
    }
    if (wholeLinesThatFit(current).split("\n").some((l) => sameRule(bare(l), text))) return "duplicate";
    return withLine(current, text).length > RULES_MAX_CHARS ? "full" : undefined;
  }

  private tell(n: Pick<Notice, "kind" | "text" | "change">): void {
    if (!usable(n.text)) return;
    this.notices = [...this.notices, { ...n, id: crypto.randomUUID(), at: this.now() }].slice(-NOTICES_MAX);
  }

  private current(): string {
    return textOf(this.read() ?? "");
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
