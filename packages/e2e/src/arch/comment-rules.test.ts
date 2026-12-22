import { describe, expect, test } from "bun:test";
import { isCommentScanned, staleAllowed, strayComments, type CommentPolicy } from "./comment-rules.js";
import policyJson from "./comment-policy.json";
import { CommentPolicySchema } from "./comment-rules.js";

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
    ["a.toml", 'a = "#no"\n# yes\n', [2]],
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
