import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Database } from "@agentic/kernel";
import { decide, type Action } from "./decide.js";
import { verdict } from "./decide-fixtures.js";
import { lineDiff } from "./diff.js";
import { fileTools, WRITE_CHARS_MAX } from "./file-tools.js";
import { placeOf } from "./places.js";
import { TaskStore } from "./store.js";
import { writeStepText } from "./texts.js";
import type { TaskTool } from "./tool.js";
import { stepOf, use } from "./tool-fixtures.js";

let home: string;
let db: Database;
let store: TaskStore;
let tools: Record<string, TaskTool>;

const at = (...parts: string[]): string => join(home, ...parts);
const read = (...parts: string[]): string => readFileSync(at(...parts), "utf8");
const run = async (name: string, call: unknown, maxChars?: number, between?: () => void): Promise<string> => (await use(tools[name]!, stepOf(call), maxChars, between)).text;
const write = (call: object, between?: () => void): Promise<string> => run("write_file", { path: at("demo", "a.md"), ...call }, undefined, between);

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "tasks-files-")));
  mkdirSync(at("demo", "sub"), { recursive: true });
  mkdirSync(at("secret"));
  writeFileSync(at("demo", "a.md"), "one\ntwo\nthree\n");
  writeFileSync(at("secret", "s"), "kept");
  db = openDb(at("tasks.sqlite"));
  store = TaskStore.open(db)!;
  tools = Object.fromEntries(fileTools({ store, home }).map((t) => [t.def.name, t]));
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

function prepared(name: string, call: object): Action {
  const result = tools[name]!.prepare(stepOf(call));
  if ("refused" in result) throw new Error(result.refused);
  return result.action;
}

function decisionFor(name: string, path: string): string {
  const grants = [{ ...placeOf(at("demo"), home)!.folders[0]!, internet: false }];
  const around = { home, dataDir: placeOf(at("engine"), home)! };
  const call = name === "write_file" ? { path, content: "x" } : { path };
  return verdict(decide(prepared(name, call), "auto", { n: 2, steps: [], grants, around }));
}

test("the four tools say what happens to them after a crash", () => {
  expect(Object.values(tools).map((t) => [t.def.name, t.afterCrash])).toStrictEqual([["list_files", "repeat"], ["read_file", "repeat"], ["write_file", "check"], ["read_result", "repeat"]]);
});

test("a call with unknown, missing or wrong fields is refused by every tool", () => {
  for (const tool of Object.values(tools)) {
    for (const bad of ["{", "null", "{}", { path: 1 }, { path: at("demo"), step: 1, extra: true }]) expect(tool.prepare(stepOf(bad))).toHaveProperty("refused");
  }
  const both = { path: at("demo", "a.md"), content: "x" };
  for (const more of [{ find: "one", append: true }, { delete: true }, { find: "" }]) expect(tools.write_file!.prepare(stepOf({ ...both, ...more }))).toHaveProperty("refused");
});

describe("a link in an allowed folder that leads out of it", () => {
  test("is judged as the place it leads to, for reading, listing and writing", () => {
    symlinkSync(at("secret"), at("demo", "out"));
    symlinkSync(at("secret", "s"), at("demo", "s"));
    expect(decisionFor("read_file", at("demo", "a.md"))).toBe("run");
    expect(["read_file", "list_files", "write_file"].map((t) => decisionFor(t, at("demo", "out", "s")).split(":")[0])).toStrictEqual(["ask folder", "ask folder", "ask file"]);
    expect([decisionFor("read_file", at("demo", "s")), decisionFor("list_files", at("demo", "out"))].map((v) => v.split(":")[0])).toStrictEqual(["ask folder", "ask folder"]);
  });

  test("made after the decision gets nothing read, listed, written or deleted", async () => {
    const swap = (): void => {
      renameSync(at("demo"), at("old"));
      symlinkSync(at("secret"), at("demo"));
    };
    const back = (): void => {
      rmSync(at("demo"));
      renameSync(at("old"), at("demo"));
    };
    writeFileSync(at("demo", "s"), "mine");
    for (const [name, call] of [
      ["read_file", { path: at("demo", "s") }],
      ["list_files", { path: at("demo") }],
      ["write_file", { path: at("demo", "s"), content: "x" }],
      ["write_file", { path: at("demo", "new"), content: "x" }],
      ["write_file", { path: at("demo", "s"), delete: true }],
    ] as const) {
      const text = await run(name, call, undefined, swap);
      expect(text).toContain("changed");
      expect(text).not.toContain("kept");
      back();
    }
    expect([readdirSync(at("secret")), read("secret", "s")]).toStrictEqual([["s"], "kept"]);
  });

  test("a link that leads nowhere is no place", async () => {
    symlinkSync(at("gone"), at("demo", "d"));
    expect(await run("write_file", { path: at("demo", "d"), content: "x" })).toStartWith("refused:");
  });
});

describe("reading", () => {
  test("a folder lists its names; a file and a missing one say so", async () => {
    symlinkSync(at("secret"), at("demo", "z"));
    expect(await run("list_files", { path: "~/demo" })).toBe("a.md (14 bytes)\nsub/\nz (link)");
    expect(await run("list_files", { path: at("demo", "sub") })).toBe("The folder is empty.");
    expect(await run("list_files", { path: at("demo", "a.md") })).toBe("This is not a folder.");
    expect(await run("list_files", { path: at("none") })).toBe("There is no such folder.");
  });

  test("a file longer than the limit comes in parts that add up to it", async () => {
    const whole = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    writeFileSync(at("demo", "long"), whole);
    let got = "";
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const text = await run("read_file", { path: at("demo", "long"), offset }, 500);
      expect(text.length).toBeLessThanOrEqual(500);
      const cut = /\n\[characters \d+ to \d+ of \d+; the rest: offset (\d+)\]$/.exec(text);
      got += cut === null ? text : text.slice(0, cut.index);
      offset = cut === null ? undefined : Number(cut[1]);
    }
    expect(got).toBe(whole);
  });

  test("what is not text, not a file or not there is named", async () => {
    writeFileSync(at("demo", "bin"), new Uint8Array([1, 0, 255]));
    writeFileSync(at("demo", "empty"), "");
    const texts = [];
    for (const name of ["bin", "empty", "sub", "none"]) texts.push(await run("read_file", { path: at("demo", name) }));
    expect(texts).toStrictEqual(["This is not a text file.", "The file is empty.", "This is not a file.", "There is no such file."]);
  });
});

describe("writing", () => {
  test("creates with its folders, replaces, appends, edits one place and deletes", async () => {
    expect(await run("write_file", { path: at("demo", "new", "b.md"), content: "b" })).toBe(`Saved ${at("demo", "new", "b.md")}`);
    expect(read("demo", "new", "b.md")).toBe("b");
    await write({ content: "four\n", append: true });
    await write({ find: "two", content: "$& 2" });
    expect(read("demo", "a.md")).toBe("one\n$& 2\nthree\nfour\n");
    await write({ content: "all" });
    expect(read("demo", "a.md")).toBe("all");
    expect(await write({ delete: true })).toBe(`Deleted ${at("demo", "a.md")}`);
    expect(readdirSync(at("demo")).sort()).toStrictEqual(["new", "sub"]);
  });

  test("another file that is a hard link to the same data keeps its text", async () => {
    linkSync(at("secret", "s"), at("demo", "s"));
    await run("write_file", { path: at("demo", "s"), content: "x" });
    expect([read("demo", "s"), read("secret", "s")]).toStrictEqual(["x", "kept"]);
  });

  test("an edit that fits no place, two places or a file that is not text changes nothing", async () => {
    writeFileSync(at("demo", "bin"), new Uint8Array([1, 0, 255]));
    const before = read("demo", "a.md");
    const texts = [await write({ find: "ten", content: "" }), await write({ find: "e\n", content: "" }), await write({ find: "x", content: "", path: at("demo", "none") })];
    texts.push(await write({ path: at("demo", "bin"), content: "x", append: true }), await write({ path: at("demo", "sub"), content: "x" }), await write({ path: at("demo", "none"), delete: true }));
    expect(texts.every((t) => t.startsWith("refused:"))).toBe(true);
    expect([read("demo", "a.md"), readFileSync(at("demo", "bin")).length]).toStrictEqual([before, 3]);
  });

  test("one call takes a limited text", async () => {
    expect(await write({ content: "x".repeat(WRITE_CHARS_MAX + 1) })).toStartWith("refused:");
    expect(await write({ content: "x".repeat(WRITE_CHARS_MAX) })).toStartWith("Saved");
  });

  test("the files of git are closed, a folder with a similar name is not", async () => {
    mkdirSync(at("demo", ".git", "hooks"), { recursive: true });
    for (const path of [[".git", "hooks", "pre-commit"], [".git", "config"], [".GIT", "config"], ["sub", ".git"]]) {
      expect(await run("write_file", { path: at("demo", ...path), content: "x" })).toStartWith("refused:");
    }
    expect(await run("write_file", { path: at("demo", ".github", "x"), content: "x" })).toStartWith("Saved");
  });

  test("a file changed after the decision is not overwritten", async () => {
    const change = (): void => writeFileSync(at("demo", "a.md"), "someone else");
    for (const call of [{ content: "x" }, { content: "x", append: true }, { delete: true }]) {
      writeFileSync(at("demo", "a.md"), "one");
      expect(await write(call, change)).toContain("changed");
      expect(read("demo", "a.md")).toBe("someone else");
    }
  });

  test("the card gets the exact change, and says when it is cut", () => {
    expect(prepared("write_file", { path: at("demo", "a.md"), find: "two", content: "2" })).toMatchObject({ change: "change", diff: { text: " one\n-two\n+2\n three\n ", truncated: false } });
    expect(prepared("write_file", { path: at("demo", "n"), content: "a\nb" })).toMatchObject({ change: "create", content: { text: "a\nb" }, diff: { text: "+a\n+b" } });
    expect(prepared("write_file", { path: at("demo", "a.md"), delete: true })).toMatchObject({ change: "delete", diff: { text: "-one\n-two\n-three\n-" } });
    expect(prepared("write_file", { path: at("demo", "n"), content: "x".repeat(9000) })).toMatchObject({ content: { truncated: true }, diff: { truncated: true } });
  });

  test("the target is the file's content: any change of it gives another one", () => {
    const target = (): unknown => tools.write_file!.prepare(stepOf({ path: at("demo", "a.md"), content: "x" }));
    const first = target();
    expect(target()).toStrictEqual(first);
    writeFileSync(at("demo", "a.md"), "one\ntwo\nthree!");
    expect(target()).not.toStrictEqual(first);
  });

  test("after a crash a finished write is recognised, an unfinished or doubtful one is not", async () => {
    const finished = (call: object): boolean => tools.write_file!.finished!(stepOf({ path: at("demo", "a.md"), ...call }));
    for (const call of [{ content: "whole" }, { delete: true }]) {
      expect(finished(call)).toBe(false);
      await write(call);
      expect(finished(call)).toBe(true);
    }
    await write({ content: "2 more" });
    expect([finished({ content: "2", find: "two" }), finished({ content: "more", append: true }), finished({ content: "2" })]).toStrictEqual([false, false, false]);
  });

  test("a deletion done before a crash is seen again as a done deletion, not as a wrong call", async () => {
    const step = { ...stepOf({ path: at("demo", "a.md"), delete: true }), status: "started" as const };
    const before = tools.write_file!.prepare(step);
    await use(tools.write_file!, step);
    const after = tools.write_file!.prepare(step);
    expect(after).toMatchObject({ action: { change: "delete" } });
    expect(after).not.toStrictEqual(before);
    expect(tools.write_file!.finished!(step)).toBe(true);
  });

  test("a change past the part the card shows still stops the write", async () => {
    const long = "x\n".repeat(20_000);
    for (const call of [{ content: "mine" }, { delete: true }]) {
      writeFileSync(at("demo", "a.md"), long);
      expect(await write(call, () => writeFileSync(at("demo", "a.md"), `${long}theirs`))).toContain("changed");
      expect(read("demo", "a.md")).toEndWith("theirs");
    }
  });

  test("the bytes around an edit and the file's mode stay as they were", async () => {
    const bytes = (text: string) => new Uint8Array(Buffer.from(`\uFEFF${text}\r\nend 😀\r\n`));
    writeFileSync(at("demo", "a.md"), bytes("two"));
    chmodSync(at("demo", "a.md"), 0o750);
    await write({ find: "two", content: "2" });
    expect(new Uint8Array(readFileSync(at("demo", "a.md")))).toStrictEqual(bytes("2"));
    expect(statSync(at("demo", "a.md")).mode & 0o777).toBe(0o750);
  });

  test("half a character, a read-only file and text in another encoding are refused", async () => {
    writeFileSync(at("demo", "a.md"), "a😀b");
    for (const call of [{ find: "\ud83d", content: "x" }, { content: "\ud83d" }]) expect(await write(call)).toContain("half of a character");
    chmodSync(at("demo", "a.md"), 0o444);
    expect(await write({ content: "x" })).toContain("read-only");
    expect(read("demo", "a.md")).toBe("a😀b");
    writeFileSync(at("demo", "latin"), new Uint8Array([0x63, 0xe9]));
    expect(await run("read_file", { path: at("demo", "latin") })).toBe("This is not a text file.");
  });

  test("what the system refuses is said in words, not thrown", async () => {
    const path = at("demo", "n".repeat(300));
    for (const [name, call] of [["read_file", { path }], ["list_files", { path }], ["write_file", { path, content: "x" }]] as const) {
      expect(await run(name, call)).toBe("refused: This name is too long.");
    }
    expect(await run("list_files", { path: at("demo") }, undefined, () => rmSync(at("demo"), { recursive: true }))).toContain("system could not");
  });
});

test("read_result gives back an earlier tool result of the same task only", async () => {
  const { id } = store.create({ threadId: "th", title: "A" }, { text: "brief" }, 1);
  const other = store.create({ threadId: "th", title: "B" }, { text: "brief" }, 1).id;
  for (const task of [id, other]) store.addStep(task, { kind: "tool", status: "done", name: "read_file", output: writeStepText({ text: `of ${task}` }) }, 1);
  const ask = (step: number) => use(tools.read_result!, { ...stepOf({ step }), taskId: id, n: 3 });
  expect(await ask(2)).toStrictEqual({ text: `of ${id}` });
  for (const step of [1, 3, 99]) expect((await ask(step)).text).toStartWith("refused:");
});

test("a diff shows the changed lines with three around them", () => {
  const lines = Array.from({ length: 12 }, (_, i) => `${i}`);
  expect(lineDiff(lines.join("\n"), lines.with(6, "six").join("\n"))).toBe(" 3\n 4\n 5\n-6\n+six\n 7\n 8\n 9");
  expect([lineDiff("", ""), lineDiff("a", ""), lineDiff("a\na", "a"), lineDiff("a", "a")]).toStrictEqual(["", "-a", " a\n-a", " a"]);
});
