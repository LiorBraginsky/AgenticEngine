import ts from "typescript";
import { z } from "zod";

export const CommentPolicySchema = z
  .object({
    directive: z.string(),
    link: z.string(),
    programText: z.array(z.string()),
    allowed: z.array(z.object({ file: z.string(), text: z.string(), why: z.enum(["approved", "help output", "waits for the owner"]) }).strict()),
  })
  .strict();
export type CommentPolicy = z.infer<typeof CommentPolicySchema>;

export interface CommentHit {
  line: number;
  text: string;
}

type Scan = (text: string, path: string) => { pos: number; end: number }[];

const matches = (text: string, token: RegExp, opener: string): { pos: number; end: number }[] =>
  [...text.matchAll(token)].filter((m) => m[0].startsWith(opener)).map((m) => ({ pos: m.index, end: m.index + m[0].length }));

const css: Scan = (text) => matches(text, /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?\*\//g, "/*");

const python: Scan = (text) =>
  matches(text, /"""(?:\\[\s\S]|[^\\])*?"""|'''(?:\\[\s\S]|[^\\])*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#[^\n]*/g, "#");

const typescript: Scan = (text, path) => {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = new Map<number, number>();
  const at = (pos: number): void => {
    for (const r of [...(ts.getLeadingCommentRanges(text, pos) ?? []), ...(ts.getTrailingCommentRanges(text, pos) ?? [])]) found.set(r.pos, r.end);
  };
  const visit = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(file);
    if (children.length === 0) {
      at(node.getFullStart());
      at(node.getEnd());
    }
    children.forEach(visit);
  };
  visit(file);
  return [...found].map(([pos, end]) => ({ pos, end })).sort((a, b) => a.pos - b.pos);
};

const html: Scan = (text, path) => {
  const embedded = [...text.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g)].flatMap((m) => {
    const offset = m.index + m[0].indexOf(">") + 1;
    const body = m[2] ?? "";
    const found = m[1] === "script" ? typescript(body, `${path}.js`) : css(body, path);
    return found.map((r) => ({ pos: r.pos + offset, end: r.end + offset }));
  });
  return [...matches(text, /<!--[\s\S]*?-->/g, "<!--"), ...embedded].sort((a, b) => a.pos - b.pos);
};

const rust: Scan = (text) => {
  const out: { pos: number; end: number }[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("//", i)) {
      const eol = text.indexOf("\n", i);
      const end = eol === -1 ? text.length : eol;
      out.push({ pos: i, end });
      i = end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      let depth = 1;
      let end = i + 2;
      while (end < text.length && depth > 0) {
        const step = text.startsWith("/*", end) ? 1 : text.startsWith("*/", end) ? -1 : 0;
        depth += step;
        end += step === 0 ? 1 : 2;
      }
      out.push({ pos: i, end });
      i = end;
      continue;
    }
    const raw = /^b?r(#*)"/.exec(text.slice(i, i + 12));
    if (raw && !/\w/.test(text[i - 1] ?? "")) {
      const close = `"${raw[1]}`;
      const at = text.indexOf(close, i + raw[0].length);
      i = at === -1 ? text.length : at + close.length;
      continue;
    }
    const quoted = /^(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\.[^']*|[^'\\])')/u.exec(text[i] === '"' ? text.slice(i) : text[i] === "'" ? text.slice(i, i + 14) : "");
    i += quoted ? quoted[0].length : 1;
  }
  return out;
};

const HASH_CODE = `(?:[^#"']|"(?:\\\\.|[^"\\\\])*"|'[^']*'|'(?![^']*')|"(?![^"]*")`;
const YAML_LINE = new RegExp(`^${HASH_CODE}|(?<=\\S)#)*?(?<=\\s|^)#`);
const SHELL_LINE = new RegExp(`^${HASH_CODE}|(?<=[^\\s;&|()])#)*?(?<=[\\s;&|()]|^)#`);
const TOML_LINE = new RegExp(`^${HASH_CODE})*?#`);
const HEREDOC = /(?<!<)<<-?\s*(["']?)([A-Za-z_][\w-]*)\1/;

const hash = (comment: RegExp): Scan => (text) => {
  const out: { pos: number; end: number }[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let heredocEnd = -1;
  lines.forEach((line, i) => {
    if (i > heredocEnd) {
      const m = comment.exec(line);
      if (m) out.push({ pos: offset + m[0].length - 1, end: offset + line.length });
      const word = HEREDOC.exec(m ? line.slice(0, m[0].length - 1) : line)?.[2];
      if (word !== undefined) heredocEnd = lines.findIndex((l, j) => j > i && l.trim() === word);
    }
    offset += line.length + 1;
  });
  return out;
};

const SCANS: [RegExp, Scan][] = [
  [/\.d\.ts$/, typescript],
  [/\.rs$/, rust],
  [/\.css$/, css],
  [/\.(html|plist|xml)$/, html],
  [/\.py$/, python],
  [/\.ya?ml$|(^|\/)\.gitignore$/, hash(YAML_LINE)],
  [/\.sh$/, hash(SHELL_LINE)],
  [/\.toml$/, hash(TOML_LINE)],
];

const OUTSIDE = /^(packages\/e2e\/src\/safety-net|orchestration|\.claude)\//;

export function isCommentScanned(path: string): boolean {
  return !OUTSIDE.test(path) && SCANS.some(([name]) => name.test(path));
}

const trimLines = (text: string): string => text.split("\n").map((l) => l.trim()).join("\n");

export function strayComments(path: string, text: string, policy: CommentPolicy): CommentHit[] {
  const scan = SCANS.find(([name]) => name.test(path))?.[1];
  if (!scan || !isCommentScanned(path)) return [];
  const directive = new RegExp(policy.directive);
  const link = new RegExp(policy.link);
  const allowed = policy.allowed.filter((a) => a.file === path).map((a) => trimLines(a.text));
  const allowedLines = new Set(allowed.flatMap((a) => a.split("\n")).filter((l) => /^(#|\/\/)/.test(l)));
  const metadata = path.endsWith(".py") ? /^# \/\/\/ script\n(?:#.*\n)*?# \/\/\/$/m.exec(text) : null;
  return scan(text, path)
    .filter((r) => metadata === null || r.pos < metadata.index || r.end > metadata.index + metadata[0].length)
    .map((r) => ({ line: text.slice(0, r.pos).split("\n").length, text: trimLines(text.slice(r.pos, r.end)) }))
    .filter((c) => !(c.line === 1 && c.text.startsWith("#!")) && !directive.test(c.text) && !link.test(c.text))
    .filter((c) => !allowed.includes(c.text) && !allowedLines.has(c.text));
}

export function staleAllowed(policy: CommentPolicy, read: (path: string) => string | null): string[] {
  return policy.allowed
    .filter((a) => !trimLines(read(a.file) ?? "").includes(trimLines(a.text)))
    .map((a) => `${a.file}: ${trimLines(a.text).split("\n")[0]}`);
}

const BLANKET_DISABLE = /(?:\/\/|\/\*)\s*eslint-disable(?:-next-line|-line)?(?=\s*(?:\*\/|--|$)|[^\n]*\bengine\/)/gm;

export function silencedCommentRule(path: string, text: string): number[] {
  if (OUTSIDE.test(path) || !/\.[cm]?[jt]sx?$/.test(path)) return [];
  return [...text.matchAll(BLANKET_DISABLE)].map((m) => text.slice(0, m.index).split("\n").length);
}
