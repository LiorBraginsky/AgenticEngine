/**
 * The leftover scan after the rewrite step: every tracked text file outside the kit that still names
 * the old package location, as one string or in path pieces. Pure: paths and texts in, hits out.
 */
import { KIT_ROOT, PACKAGE_MOVE } from "./mapping.js";
import { under } from "./paths.js";

export interface Leftover {
  file: string;
  line: number;
  text: string;
  /** "block": a code or config file, the move is not done. "later": a doc or a Rust comment. */
  kind: "block" | "later";
}

const [FIRST, ...REST] = PACKAGE_MOVE.from.split("/");
const quoted = (s: string): string => `["'\`]${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`;
/** `"packages", "daemon"`: the old location joined from pieces. */
const PIECES = new RegExp([FIRST!, ...REST].map(quoted).join("\\s*,\\s*"));
const DOC = /\.mdx?$/;

/** The column of the first hit on a line, or -1. */
function hitAt(line: string): number {
  const whole = line.indexOf(PACKAGE_MOVE.from);
  const pieces = PIECES.exec(line)?.index ?? -1;
  if (whole === -1) return pieces;
  return pieces === -1 ? whole : Math.min(whole, pieces);
}

/** Whether column `col` of a Rust line sits in a comment ("//", "///", "//!", or a block comment line). */
function inRustComment(line: string, col: number): boolean {
  const before = line.slice(0, col);
  if (before.includes("//")) return true;
  return /^\s*(\/\*|\*(\s|\/|$))/.test(line);
}

/** Text of a file, or null when it is binary (holds a NUL byte). */
export function asText(bytes: Uint8Array): string | null {
  return bytes.includes(0) ? null : new TextDecoder().decode(bytes);
}

export function scanLeftovers(files: Iterable<{ path: string; text: string }>): Leftover[] {
  const out: Leftover[] = [];
  for (const { path, text } of files) {
    if (under(path, KIT_ROOT)) continue;
    text.split("\n").forEach((line, i) => {
      const col = hitAt(line);
      if (col === -1) return;
      const later = DOC.test(path) || (path.endsWith(".rs") && inRustComment(line, col));
      out.push({ file: path, line: i + 1, text: line.trim().slice(0, 160), kind: later ? "later" : "block" });
    });
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/** The scan as printed lines; blocking hits first. */
export function formatLeftovers(hits: readonly Leftover[]): string[] {
  const block = hits.filter((h) => h.kind === "block");
  const later = hits.filter((h) => h.kind === "later");
  return [
    `== leftover scan: ${block.length} in code or config files (the move is not done while any is left)`,
    ...block.map((h) => `  ${h.file}:${h.line}: ${h.text}`),
    `== leftover scan: ${later.length} in docs and Rust comments, left for a later fix PR`,
    ...later.map((h) => `  ${h.file}:${h.line}: ${h.text}`),
  ];
}
