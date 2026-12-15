import { describe, expect, test } from "bun:test";
import { createMapper, globToRegExp, rewriteGlobList, rewriteRelative, rewriteRepoPaths } from "./paths.js";

const mapper = createMapper();

describe("mapping a path", () => {
  test("folder entries, file entries, the package itself and its untracked leftovers", () => {
    expect(mapper.map("packages/daemon/src/memory/store.ts")).toEqual({ kind: "mapped", path: "apps/daemon/domains/memory/store.ts" });
    expect(mapper.map("packages/daemon/src/providers/x/y.ts")).toEqual({ kind: "mapped", path: "apps/daemon/domains/models/providers/x/y.ts" });
    expect(mapper.map("packages/daemon/src/session.ts")).toEqual({ kind: "mapped", path: "apps/daemon/domains/agent/session.ts" });
    expect(mapper.map("packages/daemon/src/index.ts")).toEqual({ kind: "mapped", path: "apps/daemon/src/index.ts" });
    expect(mapper.map("packages/daemon")).toEqual({ kind: "mapped", path: "apps/daemon" });
    expect(mapper.map("packages/daemon/.env")).toEqual({ kind: "mapped", path: "apps/daemon/.env" });
  });

  test("an import of x.js finds the file entry x.ts and keeps its own extension", () => {
    expect(mapper.map("packages/daemon/src/turn-trace.js")).toEqual({ kind: "mapped", path: "apps/daemon/domains/agent/turn-trace.js" });
  });

  test("a folder the move splits, other packages and the frozen contracts package", () => {
    expect(mapper.map("packages/daemon/src").kind).toBe("split");
    expect(mapper.map("packages/daemon/src/nope.ts").kind).toBe("split");
    expect(mapper.map("packages/voice-worker/voice_worker.py")).toEqual({ kind: "same", path: "packages/voice-worker/voice_worker.py" });
    expect(mapper.map("packages/protocol/src/index.ts")).toEqual({ kind: "same", path: "packages/protocol/src/index.ts" });
  });
});

describe("relative paths", () => {
  test("a specifier is re-pointed from the file's new folder, an unchanged one is left alone", () => {
    const from = "packages/daemon/src/voice";
    const to = "apps/daemon/domains/voice";
    expect(rewriteRelative(mapper, "../turn-trace.js", from, to, true).value).toBe("../agent/turn-trace.js");
    expect(rewriteRelative(mapper, "../index.js", from, to, true).value).toBe("../../src/index.js");
    expect(rewriteRelative(mapper, "./hub.js", from, to, true).value).toBeNull();
    expect(rewriteRelative(mapper, "../../../voice-worker/voice_worker.py", from, to, false).value).toBe("../../../../packages/voice-worker/voice_worker.py");
    expect(rewriteRelative(mapper, "./x.js", "apps/overlay/src", "apps/overlay/src", true).value).toBeNull();
  });

  test("a file that stays reaches a moved one", () => {
    expect(rewriteRelative(mapper, "../../../../packages/daemon/src/connectors/naming.js", "apps/overlay/src/apps", "apps/overlay/src/apps", true).value).toBe(
      "../../../daemon/domains/connectors/naming.js",
    );
  });

  test("a path at a split folder is left unchanged with a warning", () => {
    const r = rewriteRelative(mapper, "..", "packages/daemon/src/memory", "apps/daemon/domains/memory", false);
    expect(r.value).toBeNull();
    expect(r.warning).toContain("splits");
  });
});

describe("repo-relative paths in free text", () => {
  test("paths, globs and the package folder in a command are rewritten; a sentence keeps its full stop", () => {
    const r = rewriteRepoPaths(mapper, `bun run --cwd packages/daemon keychain-set; see packages/daemon/src/origin.ts. "packages/daemon/**" packages/daemon/scripts/build-sidecar*.ts`);
    expect(r.text).toBe(`bun run --cwd apps/daemon keychain-set; see apps/daemon/src/origin.ts. "apps/daemon/**" apps/daemon/scripts/build-sidecar*.ts`);
    expect(r.warnings).toEqual([]);
  });

  test("a longer name that only starts like the package is not touched", () => {
    expect(rewriteRepoPaths(mapper, "packages/daemon-tools/x packages/daemonx mypackages/daemon").text).toBe("packages/daemon-tools/x packages/daemonx mypackages/daemon");
  });

  test("a split folder is reported, not guessed", () => {
    const r = rewriteRepoPaths(mapper, "packages/daemon/src/**/*.ts");
    expect(r.text).toBe("packages/daemon/src/**/*.ts");
    expect(r.warnings).toHaveLength(1);
  });
});

describe("glob lists", () => {
  const files = [
    "packages/daemon/package.json",
    "packages/daemon/src/index.ts",
    "packages/daemon/src/session.ts",
    "packages/daemon/src/memory/store.ts",
    "packages/daemon/src/models/adapters/a.ts",
    "packages/daemon/src/providers/p.ts",
    "packages/daemon/src/bridge/b.ts",
    "packages/daemon/src/projects/q.ts",
    "packages/daemon/scripts/s.ts",
    "packages/protocol/src/index.ts",
    "apps/overlay/src/main.ts",
  ];

  test("globToRegExp: ** spans folders, * stays in one segment", () => {
    expect(globToRegExp("packages/*/src/**/*.ts").test("packages/daemon/src/memory/store.ts")).toBe(true);
    expect(globToRegExp("packages/*/src/**/*.ts").test("packages/daemon/scripts/s.ts")).toBe(false);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
  });

  test("a glob over a wildcard package folder keeps its other packages and gains the moved roots", () => {
    expect(rewriteGlobList(mapper, ["packages/*/src/**/*.ts", "packages/*/scripts/**/*.ts"], "", files)).toEqual([
      "packages/*/src/**/*.ts",
      "apps/daemon/domains/**/*.ts",
      "apps/daemon/src/**/*.ts",
      "packages/*/scripts/**/*.ts",
      "apps/daemon/scripts/**/*.ts",
    ]);
  });

  test("a glob over the split src folder becomes one glob per new root; a glob inside one folder is mapped", () => {
    expect(rewriteGlobList(mapper, ["packages/daemon/src/**/*.ts"], "", files)).toEqual(["apps/daemon/domains/**/*.ts", "apps/daemon/src/**/*.ts"]);
    expect(rewriteGlobList(mapper, ["packages/daemon/src/models/adapters/**"], "", files)).toEqual(["apps/daemon/domains/models/models/adapters/**"]);
  });

  test("a package tsconfig keeps its relative globs and gains the domains folder", () => {
    expect(rewriteGlobList(mapper, ["src/**/*.ts", "scripts/**/*.ts"], "packages/daemon", files)).toEqual(["src/**/*.ts", "domains/**/*.ts", "scripts/**/*.ts"]);
  });

  test("a list that does not reach the package is returned as it was", () => {
    expect(rewriteGlobList(mapper, ["apps/overlay/src/**/*.ts"], "", files)).toEqual(["apps/overlay/src/**/*.ts"]);
  });
});
