/**
 * The pure check behind verify-pure.ts: the tree of commit 2 must be exactly the tree the kit's own
 * rewrite step makes of commit 1, byte for byte, file by file, with no extra and no missing file.
 * There is no judgment of what a change "looks like": any difference from the kit's output fails.
 */
import { createHash } from "node:crypto";

export interface TreeFile {
  mode: string;
  sha: string;
}

/** Git's object id of a blob with these bytes (sha1 repositories). */
export function blobId(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** 120 characters of a line around column `col`, with "..." where it is cut. */
function around(line: string, col: number): string {
  const start = Math.max(0, Math.min(col - 40, line.length - 120));
  const end = start + 120;
  return JSON.stringify(`${start > 0 ? "..." : ""}${line.slice(start, end)}${line.length > end ? "..." : ""}`);
}

/** The first line where two texts differ, as "line N: kit X, commit Y", both cut around the first differing character. */
export function firstDifference(want: string, got: string): string {
  const a = want.split("\n");
  const b = got.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    let col = 0;
    while (x !== undefined && y !== undefined && col < x.length && x[col] === y[col]) col++;
    const show = (s: string | undefined): string => (s === undefined ? "(no line)" : around(s, col));
    return `line ${i + 1}: kit ${show(x)}, commit ${show(y)}`;
  }
  return "same text, different bytes (encoding or a byte order mark)";
}

/**
 * Problems, or [] when `after` equals `before` with the planned new texts applied. `planned` maps a
 * path of `before` to the text the kit writes there; `text` reads a blob of either tree.
 */
export function compareToPlan(
  before: ReadonlyMap<string, TreeFile>,
  after: ReadonlyMap<string, TreeFile>,
  planned: ReadonlyMap<string, string>,
  text: (sha: string) => string,
): string[] {
  const out: string[] = [];
  for (const path of planned.keys()) if (!before.has(path)) out.push(`${path}: the kit writes this file, but commit 1 does not have it`);
  for (const [path, want] of before) {
    const got = after.get(path);
    if (got === undefined) {
      out.push(`${path}: missing in commit 2`);
      continue;
    }
    if (got.mode !== want.mode) out.push(`${path}: mode ${want.mode} -> ${got.mode}`);
    const plannedText = planned.get(path);
    const wantSha = plannedText === undefined ? want.sha : blobId(new TextEncoder().encode(plannedText));
    if (got.sha === wantSha) continue;
    const kit = plannedText ?? text(want.sha);
    const why = plannedText === undefined ? "the kit leaves this file as it is, commit 2 changes it" : "commit 2 differs from the kit's rewrite";
    out.push(`${path}: ${why}; first difference at ${firstDifference(kit, text(got.sha))}`);
  }
  for (const path of after.keys()) if (!before.has(path)) out.push(`${path}: added in commit 2, the kit adds no file`);
  return out;
}
