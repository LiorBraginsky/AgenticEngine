/**
 * Prints the sorted list of every test title, each with its file's path normalised through the
 * mapping, so the lists before and after the move compare equal:
 *
 *   bun scripts/move-kit/test-names.ts [--junit <report.xml>] > names.txt
 *
 * Without --junit it runs `bun test` with the JUnit reporter first (test failures do not stop it).
 * A title that occurs more than once in a file is printed once with its count.
 */
import { posix } from "node:path";
import { readText, removeFile, repoRoot, runCommand } from "./io.js";
import { createMapper, mapFile, type PathMapper } from "./paths.js";

export interface TestCase {
  file: string;
  classname: string;
  name: string;
}

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Every <testcase> of a JUnit report. */
export function parseJunit(xml: string): TestCase[] {
  const out: TestCase[] = [];
  for (const m of xml.matchAll(/<testcase\s([^>]*?)\/?>/g)) {
    const attrs = new Map<string, string>();
    for (const a of m[1]!.matchAll(/(\w+)="([^"]*)"/g)) attrs.set(a[1]!, decode(a[2]!));
    out.push({ file: attrs.get("file") ?? "", classname: attrs.get("classname") ?? "", name: attrs.get("name") ?? "" });
  }
  return out;
}

/** "path :: describe > title" per test (one line each), path through the mapping, sorted; repeats counted. */
export function normalisedNames(cases: readonly TestCase[], mapper: PathMapper = createMapper()): string[] {
  const counts = new Map<string, number>();
  for (const c of cases) {
    const file = mapFile(mapper, posix.normalize(c.file));
    const key = `${file} :: ${c.classname === "" ? "" : `${c.classname} > `}${c.name}`.replace(/\n/g, "\\n");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, n]) => (n === 1 ? k : `${k} (x${n})`));
}

function main(argv: readonly string[]): number {
  const root = repoRoot(".");
  const at = argv.indexOf("--junit");
  const given = at === -1 ? undefined : argv[at + 1];
  let cases: TestCase[];
  if (given !== undefined) cases = parseJunit(readText(root, given));
  else {
    // Our own report: removed again whether the run and the parse succeed or not.
    const report = posix.join(Bun.env.TMPDIR ?? "/tmp", `move-kit-junit-${crypto.randomUUID()}.xml`);
    try {
      const run = runCommand(root, ["bun", "test", "--reporter=junit", `--reporter-outfile=${report}`]);
      console.error(`bun test exited ${run.code}`);
      cases = parseJunit(readText(root, report));
    } finally {
      removeFile(report);
    }
  }
  const names = normalisedNames(cases);
  for (const n of names) console.log(n);
  console.error(`${cases.length} tests, ${names.length} distinct names`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
