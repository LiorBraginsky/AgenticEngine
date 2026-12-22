import { describe, expect, test } from "bun:test";
import { ESLint } from "eslint";
import { REPO_ROOT } from "./repo-graph.js";

const eslint = new ESLint({ cwd: REPO_ROOT });

async function found(rule: string, code: string, file: string): Promise<number[]> {
  const [result] = await eslint.lintText(code, { filePath: file });
  const parseError = result?.messages.find((m) => m.fatal === true);
  if (parseError) throw new Error(parseError.message);
  return (result?.messages ?? []).filter((m) => m.ruleId === rule).map((m) => m.line);
}

const PRODUCT_FILE = "packages/kernel/src/index.ts";

const syntax = (code: string, file = PRODUCT_FILE): Promise<number[]> => found("no-restricted-syntax", code, file);

describe("a transaction callback writes only to the database", () => {
  test("files, the mirror, the network and an async callback are reported", async () => {
    expect(
      await syntax(`db.transaction(() => {
  this.mirror(id, line);
  lines.forEach((l) => appendFileSync(file, l));
  this.store.mirrorEvent(id, line);
  writeFileAtomic(file, text, opts);
  fetch(url);
});
db.transaction(async () => {});
`),
    ).toEqual([2, 3, 4, 5, 6, 8]);
  });

  test("the same calls after the transaction, and queries inside it, are not", async () => {
    expect(await syntax("const tx = db.transaction(() => {\n  mirrorLines.push(line);\n  db.query(sql).run(id);\n});\ntx();\nthis.mirrorCommitted(id, mirrorLines);\nwriteFileAtomic(file, text, opts);\n")).toEqual([]);
  });

  test("tests are left alone", async () => {
    expect(await syntax("db.transaction(() => { writeFileSync(file, text); });\n", "packages/kernel/src/platform/db.test.ts")).toEqual([]);
  });
});

describe("a program is started by its full path", () => {
  test("a bare name is reported for every way to start a program", async () => {
    expect(await syntax('runProcess(["open", "-a", app], opts);\nstartProcess(["uv", "run"], opts);\nBun.spawn(["git"], opts);\nBun.spawnSync(["git"]);\n')).toEqual([1, 2, 3, 4]);
  });

  test("a full path, a resolved command and bare arguments are not", async () => {
    expect(await syntax('runProcess(["/usr/bin/open", "-a", app], opts);\nstartProcess(cmd, opts);\nBun.spawn([SECURITY, "-i"], opts);\nsay(["open"]);\n')).toEqual([]);
  });
});
