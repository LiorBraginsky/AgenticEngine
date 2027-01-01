import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../../scripts/reset-engine.sh");
const REAL_TOOLS = ["awk", "basename", "rm", "seq", "sort", "tr"];
const STAND_INS: Record<string, string> = {
  security: 'if [ "$1" = dump-keychain ]; then [ -z "$KEYCHAIN_EXIT" ] || exit "$KEYCHAIN_EXIT"; while IFS= read -r line; do echo "$line"; done < "$CALLS.dump"; fi',
  osascript: "",
  pkill: "",
  pgrep: "exit 1",
  sleep: "",
};
const item = (account: string, service = "agentic-engine"): string => `keychain: "/k"\n    "acct"<blob>="${account}"\n    "svce"<blob>="${service}"\n`;

let root: string;
let home: string;
let calls: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reset-engine-")));
  home = join(root, "home");
  calls = join(root, "calls");
  mkdirSync(home);
  mkdirSync(join(root, "bin"));
  writeFileSync(calls, "");
  writeFileSync(`${calls}.dump`, item("connector.mail.token") + item("OPENAI_API_KEY") + item("connector.other", "another-app"));
  for (const tool of REAL_TOOLS) {
    const real = ["/usr/bin", "/bin"].map((d) => join(d, tool)).find((p) => existsSync(p));
    if (real === undefined) throw new Error(`no ${tool} on this machine`);
    symlinkSync(real, join(root, "bin", tool));
  }
  for (const [name, body] of Object.entries(STAND_INS)) {
    writeFileSync(join(root, "bin", name), `#!/bin/sh\necho "${name} $*" >> "$CALLS"\n${body}\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function folder(path: string): string {
  mkdirSync(join(path, "models"), { recursive: true });
  mkdirSync(join(path, ".git"));
  writeFileSync(join(path, "settings.json"), "{}");
  writeFileSync(join(path, "notes.txt"), "mine");
  return path;
}
const FULL = [".git", "models", "notes.txt", "settings.json"];

async function reset(args: string[], env: Record<string, string> = {}, typed = "") {
  const proc = Bun.spawn(["/bin/bash", SCRIPT, ...args], {
    cwd: root,
    env: { PATH: join(root, "bin"), HOME: home, CALLS: calls, KEYCHAIN_EXIT: "", ...env },
    stdin: new Blob([typed]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code, calls: readFileSync(calls, "utf8").trim().split("\n") };
}

test("a reset clears Engine's folder and connector sign-ins, and keeps models, API keys and other apps' items", async () => {
  const own = folder(join(home, ".agentic-engine"));
  const r = await reset(["--yes"]);
  expect([r.code, r.err]).toEqual([0, ""]);
  expect(readdirSync(own)).toEqual(["models"]);
  expect(r.calls.filter((c) => c.startsWith("security delete"))).toEqual(["security delete-generic-password -s agentic-engine -a connector.mail.token"]);
  expect(r.out).toContain("kept: keychain OPENAI_API_KEY");
});

test("Engine's folder reached through a link is reset where it really is", async () => {
  const own = folder(join(root, "disk", ".agentic-engine"));
  symlinkSync(own, join(home, ".agentic-engine"));
  const r = await reset(["--yes"]);
  expect([r.code, r.out.includes(`Data folder: ${own}\n`)]).toEqual([0, true]);
  expect(readdirSync(own)).toEqual(["models"]);
});

test("a folder that is not Engine's is refused and nothing is touched, whichever way it is written", async () => {
  const project = folder(join(home, "project"));
  folder(home);
  symlinkSync(project, join(home, ".agentic-engine"));
  for (const dir of [project, `${home}/.`, `${home}/project/..`, home, `${home}/`, "/", join(home, ".agentic-engine"), join(home, "missing")]) {
    const r = await reset(["--yes"], { AGENTIC_DATA_DIR: dir });
    expect([dir, r.code, r.calls]).toEqual([dir, 2, [""]]);
    expect(r.err).toStartWith("refusing: ");
  }
  expect(readdirSync(project).sort()).toEqual(FULL);
  expect(readdirSync(home).sort()).toEqual([".agentic-engine", ...FULL, "project"].sort());
});

test("a folder with Engine's name that holds the home folder is refused", async () => {
  const outer = folder(join(root, ".agentic-engine"));
  const inside = join(outer, "home");
  mkdirSync(inside);
  const r = await reset(["--yes"], { HOME: inside, AGENTIC_DATA_DIR: outer });
  expect([r.code, r.calls]).toEqual([2, [""]]);
  expect(readdirSync(outer).sort()).toEqual([...FULL, "home"].sort());
});

test("when the Keychain list cannot be read, the reset stops before it deletes or quits anything", async () => {
  const own = folder(join(home, ".agentic-engine"));
  const r = await reset(["--yes"], { KEYCHAIN_EXIT: "36" });
  expect([r.code, r.calls]).toEqual([1, ["security dump-keychain"]]);
  expect(r.err).toContain("Nothing deleted.");
  expect(r.out).not.toContain("Done");
  expect(readdirSync(own).sort()).toEqual(FULL);
});

test("before it asks, the reset lists each thing that will go; any other answer deletes nothing", async () => {
  const own = folder(join(home, ".agentic-engine"));
  const no = await reset([], {}, "no\n");
  expect([no.code, no.calls]).toEqual([1, ["security dump-keychain"]]);
  expect(no.out).toContain("would remove: keychain connector.mail.token\n");
  expect(no.out).toContain(`would remove: ${own}/settings.json\n`);
  expect(readdirSync(own).sort()).toEqual(FULL);
  const yes = await reset([], {}, "reset\n");
  expect([yes.code, readdirSync(own)]).toEqual([0, ["models"]]);
});

test("the daemon is stopped by its name of today and by the one it had before", async () => {
  folder(join(home, ".agentic-engine"));
  const run = await reset(["--yes"]);
  expect(run.code).toBe(0);
  const pattern = run.calls.find((c) => c.startsWith("pkill -f "))?.slice("pkill -f ".length);
  for (const running of ["/Applications/Engine.app/Contents/MacOS/Engine Core", "/old/overlay.app/Contents/MacOS/agentic-daemon"]) {
    expect(running).toMatch(new RegExp(pattern ?? "^$"));
  }
});
