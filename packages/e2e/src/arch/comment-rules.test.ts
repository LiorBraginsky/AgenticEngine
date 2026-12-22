import { describe, expect, test } from "bun:test";
import { posix } from "node:path";
import { ESLint } from "eslint";
import policyJson from "./comment-policy.json";
import { CommentPolicySchema, isCommentScanned, silencedCommentRule, staleAllowed, strayComments, type CommentPolicy } from "./comment-rules.js";

const real = CommentPolicySchema.parse(policyJson);
const policy: CommentPolicy = { ...real, allowed: [] };
const lines = (path: string, text: string): number[] => strayComments(path, text, policy).map((c) => c.line);

describe("comments outside TypeScript", () => {
  const strays: [string, string, number[]][] = [
    ["a.rs", 'let a = "// no"; // yes\n/* one /* two */ */\nlet c = \'"\'; // yes\nlet r = r#"// " no"#;\n/// doc\n', [1, 2, 3, 5]],
    ["a.css", '.a::before { content: "/* no */"; }\n/* yes */\n', [2]],
    ["a.html", '<!-- yes -->\n<script>\nconst u = "//no"; // yes\n</script>\n<style>\n/* yes */\n</style>\n', [1, 3, 6]],
    ["a.plist", "<plist>\n<!-- yes -->\n</plist>\n", [2]],
    ["a.py", '#!/usr/bin/env python3\n"""doc\n# no\n"""\nx = "# no"  # yes\n', [5]],
    ["a.yml", 'on: "a # no"\nrun: |\n  # yes\n  echo a#no # yes\n', [3, 4]],
    ["a.sh", "#!/usr/bin/env bash\ncat <<EOF\n# no\nEOF\n# yes\necho don't # yes\n", [5, 6]],
    ["b.sh", "x=$((1 << n))\necho a;# yes\ncat <<'END-X'\n# no\nEND-X\n(# yes\n", [2, 6]],
    ["a.toml", 'a = "#no"\n# yes\nb = 1# yes\n', [2, 3]],
    [".gitignore", "# yes\n*.log\n", [1]],
    ["a.d.ts", "/// <reference types=\"x\" />\n/** yes */\ndeclare const a: 1;\n", [2]],
  ];
  for (const [path, text, expected] of strays) {
    test(`${path}: finds comments and only comments`, () => expect(lines(path, text)).toEqual(expected));
  }

  test("action version pins, links and script metadata stay", () => {
    expect(lines("a.yml", "- uses: a/b@0123 # v4.1.0\n# GHSA-aaaa-bbbb-cccc: why\n")).toEqual([]);
    expect(lines("a.rs", "// https://example.com/reason\n")).toEqual([]);
    expect(lines("a.py", "# /// script\n# dependencies = []\n# ///\n# yes\n")).toEqual([4]);
  });

  test("an allowed comment holds for its exact text in its own file", () => {
    const one: CommentPolicy = { ...policy, allowed: [{ file: "a.rs", text: "// kept\n// too", why: "approved" }] };
    expect(strayComments("a.rs", "  // kept\n  // too\n", one)).toEqual([]);
    expect(strayComments("a.rs", "// kept and more\n", one)).toHaveLength(1);
    expect(strayComments("b.rs", "// kept\n", one)).toHaveLength(1);
    expect(staleAllowed(one, () => "  // kept\n  // too\n")).toEqual([]);
    expect(staleAllowed(one, () => "// kept\n")).toEqual(["a.rs: // kept"]);
  });

  test("the safety net is left alone", () => {
    expect(isCommentScanned("packages/e2e/src/safety-net/a.py")).toBe(false);
    expect(isCommentScanned("packages/voice-worker/a.py")).toBe(true);
  });
});

describe("prose dressed as a directive or a link", () => {
  for (const text of ["# GHSA- prose", "# shellcheck is nice", "# noqa because", "# v1.2 is old"]) {
    test(text, () => expect(lines("a.sh", `${text}\n`)).toEqual([1]));
  }
});

describe("comments in TypeScript", () => {
  const eslint = new ESLint({ cwd: posix.resolve(import.meta.dir, "../../../..") });
  const strays = async (code: string, file = "packages/kernel/src/sample.ts"): Promise<number[]> => {
    const [result] = await eslint.lintText(code, { filePath: file });
    return (result?.messages ?? []).filter((m) => m.ruleId === "engine/no-comments").map((m) => m.line);
  };

  test("engine/no-comments reports prose and leaves directives and links", async () => {
    expect(await strays('// prose\n/** doc */\nexport const a = "// no"; // tail\n')).toEqual([1, 2, 3]);
    expect(await strays("// https://example.com/why\n// @ts-expect-error reason\nexport const a: 1 = 2;\n")).toEqual([]);
    expect(await strays("// eslint-enable this function retries\nexport const a = 1;\n")).toEqual([1]);
  });

  test("an allowed comment holds only in its own file, and the safety net is left alone", async () => {
    const entry = real.allowed.find((a) => a.file === "packages/protocol/src/index.ts");
    const code = `${entry?.text}\nexport const a = 1;\n`;
    expect(await strays(code, entry?.file)).toEqual([]);
    expect(await strays(code)).toEqual([1]);
    expect(await strays("// prose\nexport const a = 1;\n", "packages/e2e/src/safety-net/sample.ts")).toEqual([]);
  });

  test("a directive cannot turn the rule off unseen", () => {
    const at = (text: string): number[] => silencedCommentRule("a.ts", text);
    expect(at("/* eslint-disable */\n")).toEqual([1]);
    expect(at("a;\n// eslint-disable-next-line\n")).toEqual([2]);
    expect(at("/* eslint-disable no-eval, engine/no-comments */\n")).toEqual([1]);
    expect(at("// eslint-disable-next-line no-eval -- reason\n")).toEqual([]);
  });
});
