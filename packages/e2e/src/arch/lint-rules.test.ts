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

describe("parsed JSON is unknown until it is checked", () => {
  const json = (code: string, file = PRODUCT_FILE): Promise<number[]> => found("engine-json/is-unknown", code, file);

  test("JSON used as any, and JSON cast straight to a shape, are reported", async () => {
    expect(
      await json(`export async function read(res: Response, text: string): Promise<string> {
  const a = JSON.parse(text);
  const b = (await res.json()) as { name: string };
  const c: { name: string } = JSON.parse(text);
  return a.name + b.name + c.name + JSON.parse(text).name;
}
`),
    ).toEqual([2, 3, 4, 5]);
  });

  test("a body that the types leave as any is reported", async () => {
    expect(await json("export async function read(res: { json(): Promise<any> }): Promise<string> {\n  const body = await res.json();\n  return body.name;\n}\n")).toEqual([2]);
  });

  test("JSON that goes to unknown, to a schema or nowhere is not", async () => {
    expect(
      await json(`declare const Schema: { parse(x: unknown): { name: string }; json(): string };
export async function read(res: Response, text: string): Promise<unknown> {
  const a: unknown = JSON.parse(text);
  const b = (await res.json()) as unknown;
  Schema.parse(JSON.parse(text));
  Schema.parse(await res.json());
  JSON.parse(text);
  Schema.json();
  return [a, b].length ? res.json() : JSON.parse(text);
}
`),
    ).toEqual([]);
  });

  test("tests are left alone", async () => {
    expect(await json('export const a = JSON.parse("{}");\n', "packages/kernel/src/platform/db.test.ts")).toEqual([]);
  });
});

describe("the daemon handles the failure of work it does not wait for", () => {
  const lost = (code: string, file = PRODUCT_FILE): Promise<number[]> => found("engine-async/no-lost-failure", code, file);

  test("a promise dropped bare, with void, in a chain or in a callback is reported", async () => {
    expect(
      await lost(`declare function work(): Promise<void>;
declare function flush(): number | Promise<number>;
work();
void work();
void flush();
void work().then(() => 1);
void work().finally(() => 1);
setInterval(() => void work(), 10);
`),
    ).toEqual([3, 4, 5, 6, 7, 8]);
  });

  test("await, catch and background are not", async () => {
    expect(
      await lost(`import { background } from "./platform/background.js";
declare function work(): Promise<void>;
await work();
work().catch(() => undefined);
background(work(), "work");
export const later = work();
`),
    ).toEqual([]);
  });

  test("the overlay has its own rule, and tests are left alone", async () => {
    const code = "declare function work(): Promise<void>;\nvoid work();\nbackground(work(), \"main\");\ndeclare function background(work: Promise<void>, area: string): void;\n";
    const inOverlay = (file: string): Promise<number[]> => found("engine-overlay-async/no-lost-failure", code, file);
    expect(await lost(code)).toEqual([2]);
    expect(await inOverlay("apps/overlay/src/main.ts")).toEqual([2]);
    expect(await inOverlay("apps/overlay/src/settings/api.test.ts")).toEqual([]);
    expect(await lost(code, "packages/kernel/src/platform/db.test.ts")).toEqual([]);
  });
});

describe("one place knows where Engine keeps its data", () => {
  const CODE = `const home = "/h";
export const a = home + "/.agentic-engine/logs";
export const b = \`\${home}/.agentic-engine/logs\`;
export const c = home + "/agentic-engine";
`;

  test("the folder written out is reported in product code and in scripts", async () => {
    expect(await syntax(CODE)).toEqual([2, 3]);
    expect(await syntax(CODE, "apps/overlay/src/main.ts")).toEqual([2, 3]);
    expect(await syntax(CODE, "apps/daemon/scripts/test-client.ts")).toEqual([2, 3]);
  });

  test("the one place that knows it, and tests, are not", async () => {
    expect(await syntax(CODE, "packages/kernel/src/platform/data-dir.ts")).toEqual([]);
    expect(await syntax(CODE, "packages/kernel/src/platform/data-dir.test.ts")).toEqual([]);
  });
});

describe("a request body is read in one place, with a limit", () => {
  const body = (code: string, file = "apps/daemon/domains/memory/http-routes.ts"): Promise<number[]> => found("engine-http/one-body-reader", code, file);
  const CODE = `declare const req: Request;
await req.json();
await req.text();
await req.body?.cancel();
await req["json"]();
interface Routed extends Request { params: string }
declare const routed: Routed;
await routed.json();
declare const reply: Response;
await reply.json();
export const type = req.headers.get("content-type");
declare const matched: Bun.BunRequest<"/a/:id">;
await matched.text();
const { body } = req;
export const read = ({ json }: Request) => json;
export const generic = <T extends Request>(r: T) => r.text();
export const { headers } = req;
export const { status } = reply;
`;

  test("every other way to read a request is reported; a reply and the headers are not", async () => {
    expect(await body(CODE)).toEqual([2, 3, 4, 5, 8, 13, 14, 15, 16]);
  });

  test("the reader itself and tests are left alone", async () => {
    expect(await body(CODE, "packages/kernel/src/http/read-capped.ts")).toEqual([]);
    expect(await body(CODE, "packages/kernel/src/http/read-capped.test.ts")).toEqual([]);
  });
});

describe("a test finds a model request by its turn", () => {
  const TEST_FILE = "packages/kernel/src/sample.test.ts";

  test("the last request, and one after a count, are reported", async () => {
    expect(
      await syntax(`requests[requests.length - 1];
brain.requests[before]!.system;
model.chats()[before];
bodies.at(-1);
model.bodies().at(-1);
requests!.at(-1);
(model.requests as unknown[])[before];
`, TEST_FILE),
    ).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("a request of a fixed place, one found by its turn and other lists are not", async () => {
    expect(await syntax(`requests[0];\nrequestOfTurn(requests, "hello");\nmessages.at(-1);\nkeys[i];\n`, TEST_FILE)).toEqual([]);
  });

  test("the safety net is left alone", async () => {
    expect(await syntax("requests[before];\n", "packages/e2e/src/safety-net/s1-first-turn.test.ts")).toEqual([]);
  });
});

describe("a test does not compare undefined with toEqual", () => {
  const TEST_FILE = "packages/kernel/src/sample.test.ts";

  test("undefined in a list or an object is reported, at any depth", async () => {
    expect(
      await syntax(`expect(a).toEqual([undefined, "c40"]);
expect(a).not.toEqual({ detail: undefined });
expect(a).toEqual([{ rows: [undefined] }]);
`, TEST_FILE),
    ).toEqual([1, 2, 3]);
  });

  test("toStrictEqual, a count, and undefined in what is being checked are not", async () => {
    expect(await syntax(`expect(a).toStrictEqual([undefined]);\nexpect(a).toHaveLength(2);\nexpect(f({ order: undefined })).toEqual([1]);\n`, TEST_FILE)).toEqual([]);
  });
});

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

describe("a test cannot pass without checking anything", () => {
  const exits = (body: string, file = "packages/kernel/src/sample.test.ts"): Promise<number[]> => found("engine-tests/no-silent-exit", `test("t", async () => {\n${body}\n});\n`, file);

  test("an expect or a return under an if nothing checked before is reported", async () => {
    expect(await exits("if (!r.ok) expect(r.reason).toBe(1);")).toEqual([2]);
    expect(await exits("if (large < 40) return;\nexpect(large).toBe(1);")).toEqual([2]);
    expect(await exits("expect(a.ok).toBe(false);\nif (!a.ok && !b.ok) expect(a.x).toBe(b.x);")).toEqual([3]);
    expect(await exits("for (const e of all) if (e.kind === 1) expect(e.x).toBe(1);")).toEqual([2]);
  });

  test("an if on a value already checked, and one that checks on both sides, are not", async () => {
    expect(await exits("expect(r.ok).toBe(false);\nif (!r.ok) expect(r.reason).toBe(1);")).toEqual([]);
    expect(await exits("if (token) expect(a).toBe(1);\nelse expect(a).toBe(2);")).toEqual([]);
  });

  test("an expect in a catch needs a try that cannot end quietly", async () => {
    expect(await exits("try { act(); } catch (e) { expect(e).toBe(1); }")).toEqual([2]);
    expect(await exits("try { act(); expect.unreachable(); } catch (e) { expect(e).toBe(1); }")).toEqual([]);
    expect(await exits("let full;\ntry { full = open(); } catch { return; }\nexpect(full).toBe(1);")).toEqual([3]);
  });

  test("test.if, test.each and it are covered; a helper's own return and product code are not", async () => {
    const early = "if (x) return;\nexpect(x).toBe(1);";
    for (const head of ["test.if(mac)", "test.each([1])", "it"]) expect(await found("engine-tests/no-silent-exit", `${head}("t", () => {\n${early}\n});\n`, "packages/kernel/src/sample.test.ts")).toEqual([2]);
    expect(await exits("const f = () => { if (x) return 1; };\nexpect(f()).toBe(1);")).toEqual([]);
    expect(await exits(early, PRODUCT_FILE)).toEqual([]);
  });
});

describe("tests start the daemon in one environment", () => {
  const launches = (code: string, file = "packages/e2e/src/sample.ts"): Promise<number[]> => found("engine-daemon/one-env", code, file);
  const ENTRY = 'const ENTRY = join(REPO_ROOT, "apps/daemon/src/index.ts");\n';

  test("an environment of its own, or none, is reported", async () => {
    expect(await launches(`${ENTRY}Bun.spawn(["bun", ENTRY], { env: { ...process.env } });\nBun.spawn(["bun", ENTRY]);\nstartProcess(["bun", ENTRY], { env });\nBun.spawn({ cmd: ["bun", ENTRY], env: {} });\n`)).toEqual([2, 3, 4, 5]);
    expect(await launches('const ENTRY = join(import.meta.dir, "index.ts");\nBun.spawn(["bun", ENTRY], { env: {} });\n', "apps/daemon/src/sample.test.ts")).toEqual([2]);
  });

  test("daemonEnv, a build of the daemon and other programs are not", async () => {
    expect(await launches(`${ENTRY}const env = daemonEnv(place, { A: "1" });\nBun.spawn(["bun", ENTRY], { env });\nBun.spawn(["bun", ENTRY], { env: daemonEnv(place) });\nBun.spawnSync(["bun", "build", ENTRY]);\nBun.spawn(["bun", "other/index.ts"]);\n`)).toEqual([]);
  });
});

describe("text never becomes code", () => {
  test("text run as a program is reported, in tests too", async () => {
    const code = `export function run(text: string): unknown {
  eval(text);
  setTimeout("run()", 1);
  return new Function(text);
}
`;
    for (const file of [PRODUCT_FILE, "packages/kernel/src/platform/db.test.ts"]) {
      expect([await found("no-eval", code, file), await found("no-implied-eval", code, file), await found("no-new-func", code, file)]).toEqual([[2], [3], [4]]);
    }
  });

  test("a command given to a shell is reported, in product code and in scripts", async () => {
    const code = `declare const Bun: { $: (t: TemplateStringsArray, ...v: string[]) => void };
declare function start(argv: string[], opts?: object): void;
declare function execSync(command: string): void;
declare const cp: { execSync(command: string): void; spawn(program: string, args: string[]): void };
export function run(path: string): void {
  start(["sh", "-c", path]);
  start(["/bin/zsh", "-lc", "ls"]);
  start(["/usr/bin/env", "bash", "-c", path]);
  start(["/bin/ls"], { shell: true });
  Bun.$\`ls \${path}\`;
  execSync(path);
  cp.execSync(path);
  cp.spawn("/bin/sh", ["-c", path]);
  start(["/bin/bash", "-ce", path], { "shell": "/bin/zsh" });
}
`;
    for (const file of [PRODUCT_FILE, "apps/daemon/scripts/build-app.ts"]) expect(await syntax(code, file)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 14]);
  });

  test("a program started with a list of arguments is not", async () => {
    expect(
      await syntax(`declare function start(argv: string[], opts?: object): void;
declare const db: { exec(sql: string): void };
export function run(path: string): void {
  start(["/usr/bin/python3", "-c", path]);
  start(["/bin/sh", path], { shell: false });
  db.exec("PRAGMA user_version");
}
`),
    ).toEqual([]);
  });

  test("text put into the page as HTML is reported", async () => {
    expect(
      await syntax(`export function show(el: HTMLElement, text: string): void {
  el.innerHTML = text;
  el.outerHTML = \`<b>\${text}</b>\`;
  el["innerHTML"] += text;
  Object.assign(el, { innerHTML: text });
  el.insertAdjacentHTML("beforeend", text);
  document.write(text);
}
`, "apps/overlay/src/ui/ds.ts"),
    ).toEqual([2, 3, 4, 5, 6, 7]);
  });

  test("fixed HTML, reading it and textContent are not", async () => {
    expect(
      await syntax(`export function show(el: HTMLElement, text: string): string {
  el.innerHTML = "";
  el.innerHTML = \`<br>\`;
  el.insertAdjacentHTML("beforeend", "<hr>");
  el.textContent = text;
  return el.innerHTML;
}
`, "apps/overlay/src/ui/ds.ts"),
    ).toEqual([]);
  });
});
