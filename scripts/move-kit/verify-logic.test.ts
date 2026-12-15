import { describe, expect, test } from "bun:test";
import { blobId, compareToPlan, firstDifference, type TreeFile } from "./verify-logic.js";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** A tree from path -> text, and a reader for its blobs. */
function trees(...sets: Record<string, string>[]): { tree: (files: Record<string, string>) => Map<string, TreeFile>; text: (sha: string) => string } {
  const blobs = new Map<string, string>();
  for (const files of sets) for (const t of Object.values(files)) blobs.set(blobId(enc(t)), t);
  return {
    tree: (files) => new Map(Object.entries(files).map(([p, t]) => [p, { mode: "100644", sha: blobId(enc(t)) }])),
    text: (sha) => blobs.get(sha) ?? "",
  };
}

describe("verify-pure's comparison with the kit's own rewrite", () => {
  test("blob ids are git's", () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(blobId(enc("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  const c1 = { "a.ts": `import { a } from "../a.js";\nexport const b = a + 1;\n`, "b.json": `{ "x": "dev" }\n` };
  const kit = new Map([["a.ts", `import { a } from "../../src/a.js";\nexport const b = a + 1;\n`]]);

  test("commit 2 equal to the kit's result passes", () => {
    const c2 = { ...c1, "a.ts": kit.get("a.ts")! };
    const t = trees(c1, c2);
    expect(compareToPlan(t.tree(c1), t.tree(c2), kit, t.text)).toEqual([]);
  });

  test("an extra change in a file the kit rewrites fails at its first differing line", () => {
    const c2 = { ...c1, "a.ts": kit.get("a.ts")!.replace("a + 1", "a - 1") };
    const t = trees(c1, c2);
    expect(compareToPlan(t.tree(c1), t.tree(c2), kit, t.text)).toEqual([
      `a.ts: commit 2 differs from the kit's rewrite; first difference at line 2: kit "export const b = a + 1;", commit "export const b = a - 1;"`,
    ]);
  });

  test("a change to a file the kit leaves alone fails, even a single word", () => {
    const c2 = { "a.ts": kit.get("a.ts")!, "b.json": `{ "x": "start" }\n` };
    const t = trees(c1, c2);
    expect(compareToPlan(t.tree(c1), t.tree(c2), kit, t.text)[0]).toContain("b.json: the kit leaves this file as it is, commit 2 changes it");
  });

  test("the kit's rewrite left out of commit 2 fails", () => {
    const t = trees(c1);
    expect(compareToPlan(t.tree(c1), t.tree(c1), kit, t.text)[0]).toContain("a.ts: commit 2 differs from the kit's rewrite; first difference at line 1");
  });

  test("an added, a missing and a mode-changed file fail", () => {
    const c2 = { "a.ts": kit.get("a.ts")!, "c.ts": "x\n" };
    const t = trees(c1, c2);
    const after = t.tree(c2);
    after.set("a.ts", { ...after.get("a.ts")!, mode: "100755" });
    expect(compareToPlan(t.tree(c1), after, kit, t.text)).toEqual(["a.ts: mode 100644 -> 100755", "b.json: missing in commit 2", "c.ts: added in commit 2, the kit adds no file"]);
  });

  test("the first differing line names a missing line too", () => {
    expect(firstDifference("a\nb\n", "a\n")).toBe(`line 2: kit "b", commit ""`);
    expect(firstDifference("a\n", "a\nb")).toBe(`line 2: kit "", commit "b"`);
    expect(firstDifference("a", "a\nb")).toBe(`line 2: kit (no line), commit "b"`);
  });

  test("a long line is shown around its first differing character", () => {
    const kit = `${"x".repeat(200)}sha512-AAAA${"y".repeat(200)}`;
    const got = kit.replace("sha512-AAAA", "sha512-BBBB");
    const shown = firstDifference(kit, got);
    expect(shown).toStartWith(`line 1: kit "...${"x".repeat(33)}sha512-AAAA`);
    expect(shown).toContain(`commit "...${"x".repeat(33)}sha512-BBBB`);
  });
});
