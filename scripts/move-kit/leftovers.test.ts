import { describe, expect, test } from "bun:test";
import { asText, formatLeftovers, scanLeftovers } from "./leftovers.js";

describe("leftover scan", () => {
  const files = [
    { path: "apps/overlay/src/a.ts", text: `const ok = "apps/daemon/src";\nconst bad = "packages/daemon/src/x.ts";\n` },
    { path: "apps/overlay/src/b.test.ts", text: `const D = ["..", "..", "packages", "daemon", "src"].join("/");\nconst E = join(root, 'packages',  'daemon');\n` },
    { path: "package.json", text: `{ "scripts": { "x": "bun packages/daemon/scripts/a.ts" } }\n` },
    { path: "README.md", text: "Run packages/daemon by hand.\n" },
    { path: "apps/overlay/src-tauri/src/lib.rs", text: `/// see packages/daemon/src/index.ts\nlet a = 1; // packages/daemon\n * packages/daemon in a block\nlet p = "packages/daemon";\n` },
    { path: "scripts/move-kit/mapping.ts", text: `export const from = "packages/daemon";\n` },
    { path: "packages/e2e/src/x.ts", text: `const fine = ["packages", "e2e"];\n` },
  ];

  test("code and config hits block, docs and Rust comments are left for later, the kit itself is not scanned", () => {
    const hits = scanLeftovers(files);
    expect(hits.map((h) => `${h.kind} ${h.file}:${h.line}`)).toEqual([
      "later README.md:1",
      "later apps/overlay/src-tauri/src/lib.rs:1",
      "later apps/overlay/src-tauri/src/lib.rs:2",
      "later apps/overlay/src-tauri/src/lib.rs:3",
      "block apps/overlay/src-tauri/src/lib.rs:4",
      "block apps/overlay/src/a.ts:2",
      "block apps/overlay/src/b.test.ts:1",
      "block apps/overlay/src/b.test.ts:2",
      "block package.json:1",
    ]);
    const out = formatLeftovers(hits);
    expect(out[0]).toBe("== leftover scan: 5 in code or config files (the move is not done while any is left)");
    expect(out).toContain("== leftover scan: 4 in docs and Rust comments, left for a later fix PR");
    expect(out).toContain(`  apps/overlay/src/a.ts:2: const bad = "packages/daemon/src/x.ts";`);
  });

  test("a clean tree has no hits; binary files are skipped", () => {
    expect(scanLeftovers([{ path: "a.ts", text: `const x = "apps/daemon";\n` }])).toEqual([]);
    expect(asText(new Uint8Array([112, 0, 113]))).toBeNull();
    expect(asText(new TextEncoder().encode("packages/daemon"))).toBe("packages/daemon");
  });
});
