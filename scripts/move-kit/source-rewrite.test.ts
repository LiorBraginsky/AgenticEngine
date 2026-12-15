import { describe, expect, test } from "bun:test";
import { createMapper } from "./paths.js";
import { rewriteSource } from "./source-rewrite.js";

const mapper = createMapper();
const OLD = "packages/daemon/src/voice/hub.ts";
const NEW = "apps/daemon/domains/voice/hub.ts";

function rewrite(text: string, oldPath = OLD, newPath = NEW, known: (p: string) => boolean = () => false) {
  return rewriteSource(mapper, oldPath, newPath, text, known);
}

describe("import specifiers", () => {
  test("static, re-export, dynamic, type-position and mocked module specifiers are re-pointed", () => {
    const before = [
      `import { TurnTrace } from "../turn-trace.js";`,
      `export { x } from "../providers/brain-provider.js";`,
      `import type { A } from "./voice-session.js";`,
      `const m = await import("../index.js");`,
      `let s: ReturnType<typeof import("../index.js").startDaemon>;`,
      `const t: import("../turn-trace.js").TraceEntry[] = [];`,
      `mock.module("../memory/store.js", () => ({}));`,
      `import { z } from "zod";`,
    ].join("\n");
    const after = [
      `import { TurnTrace } from "../agent/turn-trace.js";`,
      `export { x } from "../models/providers/brain-provider.js";`,
      `import type { A } from "./voice-session.js";`,
      `const m = await import("../../src/index.js");`,
      `let s: ReturnType<typeof import("../../src/index.js").startDaemon>;`,
      `const t: import("../agent/turn-trace.js").TraceEntry[] = [];`,
      `mock.module("../memory/store.js", () => ({}));`,
      `import { z } from "zod";`,
    ].join("\n");
    expect(rewrite(before).text).toBe(after);
  });

  test("a file that does not move but imports a moved one", () => {
    const text = `import { startDaemon } from "../../../../packages/daemon/src/index.js";`;
    expect(rewrite(text, "apps/overlay/src/ws/x.test.ts", "apps/overlay/src/ws/x.test.ts").text).toBe(`import { startDaemon } from "../../../daemon/src/index.js";`);
  });

  test("a file that has nothing to do with the move comes back byte for byte", () => {
    const text = `// a comment\nimport { a } from "./a.js";\nexport const b = "packages/protocol/src/x.ts" + a;\n`;
    expect(rewrite(text, "apps/overlay/src/a.ts", "apps/overlay/src/a.ts").text).toBe(text);
  });
});

describe("paths joined to the file's own folder", () => {
  test("join/resolve on import.meta.dir, an aliased join, and a const anchor; the later segments stay", () => {
    const before = [
      `import { join as pjoin, resolve } from "node:path";`,
      `const W = resolve(import.meta.dir, "../../../voice-worker/voice_worker.py");`,
      `const T = pjoin(import.meta.dir, "..", "memory", "token-store.ts");`,
      `const ROOT = resolve(import.meta.dir, "../../../..");`,
      `const E = pjoin(ROOT, "packages/daemon/src/index.ts");`,
    ].join("\n");
    const after = [
      `import { join as pjoin, resolve } from "node:path";`,
      `const W = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");`,
      `const T = pjoin(import.meta.dir, "..", "memory", "token-store.ts");`,
      `const ROOT = resolve(import.meta.dir, "../../../..");`,
      `const E = pjoin(ROOT, "apps/daemon/src/index.ts");`,
    ].join("\n");
    expect(rewrite(before).text).toBe(after);
  });

  test("only the first segment changes when a later one still fits", () => {
    const text = `const p = join(import.meta.dir, "memory", "token-store.ts");`;
    const r = rewrite(text, "packages/daemon/src/log-guard.process.test.ts", "apps/daemon/src/log-guard.process.test.ts");
    expect(r.text).toBe(`const p = join(import.meta.dir, "../domains/memory", "token-store.ts");`);
  });

  test("a folder anchored on dirname(fileURLToPath(import.meta.url)) re-points paths joined to it", () => {
    const before = `const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..");\ncopy(resolve(dir, "../voice-worker", NAME));`;
    const after = `const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..");\ncopy(resolve(dir, "../../packages/voice-worker", NAME));`;
    expect(rewrite(before, "packages/daemon/scripts/build-sidecar.ts", "apps/daemon/scripts/build-sidecar.ts").text).toBe(after);
  });

  test("a path at a folder the move splits is left as it is and reported", () => {
    const text = `const srcRoot = join(import.meta.dir, "..");`;
    const r = rewrite(text, "packages/daemon/src/memory/a.test.ts", "apps/daemon/domains/memory/a.test.ts");
    expect(r.text).toBe(text);
    expect(r.warnings.join("\n")).toContain("splits");
  });

  test("a bare relative string that names an existing path from its own folder is re-pointed and reported", () => {
    const text = `return resolve(moduleDir, "../../../voice-worker/voice_worker.py");`;
    const known = (p: string) => p === "packages/voice-worker/voice_worker.py";
    const r = rewrite(text, "packages/daemon/src/voice/worker-host.ts", "apps/daemon/domains/voice/worker-host.ts", known);
    expect(r.text).toBe(`return resolve(moduleDir, "../../../../packages/voice-worker/voice_worker.py");`);
    expect(r.warnings.join("\n")).toContain("taken as relative to its own folder");
  });
});

describe("a folder built from segments and the paths continued from it", () => {
  test("the segments keep their count; each continuation is re-pointed from the folder's new home", () => {
    const before = [
      `const DAEMON_SRC = ["..", "..", "..", "..", "packages", "daemon", "src"].join("/");`,
      "const a = await import(`${DAEMON_SRC}/index.js`);",
      "const b = await import(`${DAEMON_SRC}/memory/token-store.js`);",
    ].join("\n");
    const after = [
      `const DAEMON_SRC = ["..", "..", "..", "..", "apps", "daemon", "src"].join("/");`,
      "const a = await import(`${DAEMON_SRC}/index.js`);",
      "const b = await import(`${DAEMON_SRC}/../domains/memory/token-store.js`);",
    ].join("\n");
    const known = (p: string) => p === "packages/daemon/src" || p === "packages/daemon/src/index.ts";
    const r = rewrite(before, "apps/overlay/src/voice/a.realio.test.ts", "apps/overlay/src/voice/a.realio.test.ts", known);
    expect(r.text).toBe(after);
    expect(r.warnings.join("\n")).toContain("taken as apps/daemon/src, where its index.ts goes");
  });
});

describe("repo-relative strings and comments", () => {
  test("a path under some other root folder is rewritten too", () => {
    const text = `expect(resolveWorkerScript({}, "/repo/packages/daemon/src/voice")).toBe("/repo/packages/voice-worker/voice_worker.py");`;
    expect(rewrite(text).text).toBe(`expect(resolveWorkerScript({}, "/repo/apps/daemon/domains/voice")).toBe("/repo/packages/voice-worker/voice_worker.py");`);
  });

  test("a command string and a comment get the new path; the code around them does not change", () => {
    const before = `/** See packages/daemon/src/origin.ts. */\nconst FIX = "bun run --cwd packages/daemon keychain-set"; // packages/daemon/src/models/config.ts\n`;
    const after = `/** See apps/daemon/src/origin.ts. */\nconst FIX = "bun run --cwd apps/daemon keychain-set"; // apps/daemon/domains/models/models/config.ts\n`;
    expect(rewrite(before, "apps/overlay/src/a.ts", "apps/overlay/src/a.ts").text).toBe(after);
  });

  test("template literal parts are rewritten too", () => {
    const before = "const s = `bun ${flag} packages/daemon/scripts/x.ts ${y}`;";
    expect(rewrite(before, "scripts/a.ts", "scripts/a.ts").text).toBe("const s = `bun ${flag} apps/daemon/scripts/x.ts ${y}`;");
  });
});
