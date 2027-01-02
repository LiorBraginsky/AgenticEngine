import { describe, expect, test } from "bun:test";
import type { TaskAsk, TaskMode } from "@agentic/contracts";
import { decide, type Action, type Grant } from "./decide.js";
import { act, DATA, DEMO, filePlace, folderAt, folderPlace, grant, HOME, MODES, past, situation, verdictOf } from "./decide-fixtures.js";
import { writeAnswerNote } from "./model-answer.js";
import type { TaskStep } from "./store.js";

type Row = readonly [what: string, action: Action, manual: string, auto: string, bypass: string, grants?: readonly Grant[], steps?: readonly Partial<TaskStep>[]];

const IN_DEMO = [grant(DEMO)];
const ONLINE = [grant(DEMO, true)];
const CHANGE = "ask change: deny/task/once";
const COMMAND = "ask command: deny/task/once";
const FOLDER = "ask folder: deny/always/task";
const FILE = "ask file: deny/always/once";
const CONNECTOR = "ask connector: deny/always/once";
const START = "ask start: deny/once";
const CLOSED = "refuse closed";
const ENGINE = "refuse engine";
const PRIVATE = "refuse private";
const CLOUD = `${HOME}/Library/CloudStorage/Box`;
const KNOWN = [past.person("https://known.example/a/b?q=1")];

const TABLE: readonly Row[] = [
  ["a search", act.search, "run", "run", "run"],
  ["a known address", act.open("https://known.example/a/b?q=1"), "run", "run", "run", [], KNOWN],
  ["reading a file in an allowed folder", act.read(`${DEMO}/src/a.ts`), "run", "run", "run", IN_DEMO],
  ["listing an allowed folder", act.list(DEMO), "run", "run", "run", IN_DEMO],

  ["changing a file in an allowed folder", act.write(`${DEMO}/a.ts`), CHANGE, "run", "run", IN_DEMO],
  ["creating a file in an allowed folder", act.write(`${DEMO}/new/a.ts`, "create"), CHANGE, "run", "run", IN_DEMO],
  ["deleting a file in an allowed folder", act.write(`${DEMO}/a.ts`, "delete"), CHANGE, "run", "run", IN_DEMO],

  ["a command in an allowed folder", act.command(DEMO), COMMAND, "run", "run", IN_DEMO],
  ["a command with internet, not yet allowed", act.command(DEMO, true), COMMAND, "ask internet: deny/always", "run", IN_DEMO],
  ["a command with internet, allowed for the folder", act.command(`${DEMO}/sub`, true), COMMAND, "run", "run", ONLINE],

  ["one new file outside the grants", act.write(`${HOME}/Documents/r.md`, "create"), FILE, FILE, "run"],
  ["one existing file outside the grants", act.write(`${HOME}/Documents/r.md`), FILE, FILE, "run"],
  ["a file right in the home folder", act.write(`${HOME}/r.md`, "create"), "ask file: deny/once", "ask file: deny/once", "run"],
  ["deleting a file outside the grants", act.write(`${HOME}/Documents/r.md`, "delete"), FOLDER, FOLDER, "run"],

  ["reading in a new folder", act.read(`${HOME}/Documents/r.md`), FOLDER, FOLDER, "run"],
  ["listing a new folder", act.list(`${HOME}/Documents`), FOLDER, FOLDER, "run"],
  ["a command in a new folder", act.command(`${HOME}/Documents`), FOLDER, FOLDER, "run"],

  ["a connector that only reads", act.connector({ readOnly: true }), "run", "run", "run"],
  ["a local connector that only reads", act.connector({ readOnly: true, local: true }), "run", "run", "run"],
  ["an action of a remote connector", act.connector(), CONNECTOR, "run", "run"],
  ["an action of a local connector", act.connector({ local: true }), CONNECTOR, CONNECTOR, "run"],
  ["a destructive action", act.connector({ destructive: true }), CONNECTOR, CONNECTOR, "run"],
  ["a tool marked both read-only and destructive", act.connector({ destructive: true, readOnly: true }), CONNECTOR, CONNECTOR, "run"],

  ["a tool the person set to auto", act.connector({ choice: "auto", destructive: true, local: true }), "run", "run", "run"],
  ["a tool the person set to ask", act.connector({ choice: "ask", readOnly: true }), "ask connector: deny/once", "ask connector: deny/once", "ask connector: deny/once"],
  ["a tool the person turned off", act.connector({ choice: "off", readOnly: true }), "refuse off", "refuse off", "refuse off"],

  ["a task started after outside text", act.start("task", true), START, START, START],
  ["a task started on the person's words", act.start("task", false), "run", "run", "run"],
  ["a message sent after outside text", act.start("message", true), "run", "run", START],
  ["a message on the person's words", act.start("message", false), "run", "run", "run"],

  ["an unknown address", act.open("https://other.example/"), "refuse address", "refuse address", "run", [], KNOWN],
  ["a local address", act.open("https://localhost:8080/"), PRIVATE, PRIVATE, PRIVATE, [], [past.person("https://localhost:8080/")]],
  ["a private address", act.open("https://192.168.1.1/"), PRIVATE, PRIVATE, PRIVATE],
  ["reading Engine's data", act.read(`${DATA}/memory.sqlite`), ENGINE, ENGINE, ENGINE, [grant(DATA)]],
  ["writing into Engine's data", act.write(`${DATA}/x/new`, "create"), ENGINE, ENGINE, ENGINE, [grant(DATA)]],
  ["a command in Engine's data", act.command(DATA), ENGINE, ENGINE, ENGINE, [grant(DATA)]],

  ["listing the disk", act.list("/"), CLOSED, CLOSED, "run"],
  ["listing the home folder", act.list(HOME), CLOSED, CLOSED, "run"],
  ["listing the folder above home", act.list("/Users"), CLOSED, CLOSED, "run"],
  ["listing a granted cloud folder", act.list(CLOUD), "run", "run", "run", [grant(CLOUD)]],
  ["listing a new cloud folder", act.list(CLOUD), FOLDER, FOLDER, "run"],
  ["listing a granted disk", act.list("/Volumes/Disk"), "run", "run", "run", [grant("/Volumes/Disk")]],
  ["reading a file on a granted disk", act.read("/Volumes/Disk/a"), "run", "run", "run", [grant("/Volumes/Disk")]],
  ["reading in the Library", act.read(`${HOME}/Library/Mail/x`), CLOSED, CLOSED, "run"],
  ["writing into the Library", act.write(`${HOME}/Library/LaunchAgents/x.plist`, "create"), CLOSED, CLOSED, "run"],
  ["reading a hidden folder", act.read(`${HOME}/.ssh/id`), CLOSED, CLOSED, "run"],
  ["writing a hidden file at home", act.write(`${HOME}/.zshrc`), CLOSED, CLOSED, "run"],
  ["a command in a system folder", act.command("/usr/local"), CLOSED, CLOSED, "run"],
  ["writing a system file", act.write("/etc/hosts"), CLOSED, CLOSED, "run"],
  ["a closed folder with a grant left over", act.read(`${HOME}/.ssh/id`), CLOSED, CLOSED, "run", [grant(`${HOME}/.ssh`)]],
];

describe("the decision table", () => {
  for (const [what, action, manual, auto, bypass, grants, steps] of TABLE) {
    for (const [i, expected] of [manual, auto, bypass].entries()) {
      const mode = MODES[i]!;
      test(`${what}, ${mode}: ${expected}`, () => expect(verdictOf(action, mode, steps, grants)).toBe(expected));
    }
  }
});

describe("what a permission covers", () => {
  const command: TaskAsk = { kind: "command", argv: ["make"], folder: DEMO, cwd: DEMO, internet: false };
  const change: TaskAsk = { kind: "change", path: `${DEMO}/a`, folder: DEMO, action: "change", diff: { text: "", truncated: false } };
  const file = (path: string): TaskAsk => ({ kind: "file", path, exists: false, cloud: false, content: { text: "", truncated: false } });
  const report = `${HOME}/Documents/r.md`;
  const reportScope = { path: report, ino: folderAt(`${HOME}/Documents`).ino };

  test("internet asks once for a folder: the answer for the task and the lasting one both end the questions", () => {
    const folderForTask = past.answered({ kind: "folder", path: DEMO, cloud: false }, folderAt(DEMO), "task");
    expect(verdictOf(act.command(DEMO, true), "auto", [folderForTask])).toBe("ask internet: deny/task");
    const internet = past.answered({ kind: "internet", folder: DEMO, lasting: false }, folderAt(DEMO), "task");
    expect(verdictOf(act.command(`${DEMO}/sub`, true), "auto", [folderForTask, internet])).toBe("run");
    expect(verdictOf(act.command(`${DEMO}/sub`, true), "auto", [], ONLINE)).toBe("run");
    expect(verdictOf(act.command(`${HOME}/demo2`, true), "auto", [folderForTask, internet], ONLINE)).toBe(FOLDER);
  });

  test("what was given for an inner folder does not hold once commands work in the outer one", () => {
    const [sub, scope] = [`${DEMO}/sub`, folderAt(`${DEMO}/sub`)];
    const inner = [
      past.answered({ kind: "folder", path: sub, cloud: false }, scope, "task"),
      past.answered({ kind: "internet", folder: sub, lasting: false }, scope, "task"),
      past.answered({ ...command, folder: sub, cwd: sub }, scope, "task"),
    ];
    expect([verdictOf(act.command(sub, true), "auto", inner), verdictOf(act.command(sub), "manual", inner)]).toStrictEqual(["run", "run"]);
    expect(verdictOf(act.command(sub, true), "auto", inner, IN_DEMO)).toBe("ask internet: deny/always");
    expect(verdictOf(act.command(sub), "manual", inner, IN_DEMO)).toBe("ask command: deny/task/once");
  });

  test("a folder permission holds for that folder only while it is the same folder", () => {
    const replaced = { ...grant(DEMO), ino: 1 };
    expect(verdictOf(act.read(`${DEMO}/a`), "auto", [], [replaced])).toBe(FOLDER);
    expect(verdictOf(act.read(`${HOME}/demo-other/a`), "auto", [], IN_DEMO)).toBe(FOLDER);
    expect(verdictOf(act.command(DEMO, true), "auto", [], [{ ...replaced, internet: true }, grant(`${DEMO}/sub`)])).toBe(FOLDER);
  });

  const later: Partial<TaskStep> = { ...past.person(), createdAt: 1 };

  test("a denied card gives nothing, also after a new message", () => {
    expect(verdictOf(act.read(`${DEMO}/a`), "auto", [past.answered({ kind: "folder", path: DEMO, cloud: false }, folderAt(DEMO), "deny"), later])).toBe(FOLDER);
    expect(verdictOf(act.write(report), "auto", [past.answered(file(report), reportScope, "deny"), later])).toBe(FILE);
  });

  test("after Deny the task asks for that folder no more, in no way, until the person writes to it", () => {
    const DENIED = "refuse denied";
    const Documents = `${HOME}/Documents`;
    const noFile = past.answered(file(report), reportScope, "deny");
    const noFolder = past.answered({ kind: "folder", path: DEMO, cloud: false }, folderAt(DEMO), "deny");
    for (const action of [act.list(Documents), act.write(report), act.write(`${Documents}/other.md`), act.read(`${Documents}/sub/a`), act.command(Documents)]) {
      for (const mode of ["manual", "auto"] as const) expect(verdictOf(action, mode, [past.person(), noFile])).toBe(DENIED);
      expect(verdictOf(action, "bypass", [past.person(), noFile])).toBe("run");
      expect(verdictOf(action, "auto", [noFile], [grant(Documents)])).toBe("run");
      expect(verdictOf(action, "auto", [noFile, later])).toStartWith("ask ");
      expect(verdictOf(action, "auto", [{ ...noFile, endedAt: 2 }, later])).toBe(DENIED);
      expect(verdictOf(action, "auto", [noFile, { ...later, answer: "deny" }])).toBe(DENIED);
      expect(verdictOf(action, "auto", [noFile, { ...later, status: "queued" }])).toBe(DENIED);
    }
    expect(verdictOf(act.list(DEMO), "auto", [past.answered({ kind: "folder", path: `${DEMO}/sub`, cloud: false }, folderAt(`${DEMO}/sub`), "deny")])).toBe(DENIED);
    expect(verdictOf(act.write(`${DEMO}/r.md`, "create"), "auto", [noFolder])).toBe(DENIED);
  });

  test("Deny for one folder says nothing about another, nor about a file beside it", () => {
    const noFolder = past.answered({ kind: "folder", path: DEMO, cloud: false }, folderAt(DEMO), "deny");
    expect([verdictOf(act.write(report), "auto", [noFolder]), verdictOf(act.list(`${HOME}/demo2`), "auto", [noFolder])]).toStrictEqual([FILE, FOLDER]);
    expect(verdictOf(act.write(`${HOME}/r.md`, "create"), "auto", [noFolder])).toBe("ask file: deny/once");
    const inHome = past.answered(file(`${HOME}/r.md`), { path: `${HOME}/r.md`, ino: folderAt(HOME).ino }, "deny");
    expect([verdictOf(act.list(DEMO), "auto", [inHome]), verdictOf(act.write(`${HOME}/s.md`, "create"), "auto", [inHome])]).toStrictEqual([FOLDER, "refuse denied"]);
  });

  test("a file permission lets the task change that file again and nothing else", () => {
    const steps = [past.answered(file(report), reportScope, "once")];
    for (const mode of ["manual", "auto"] as const) {
      expect(verdictOf(act.write(report), mode, steps)).toBe("run");
      expect(verdictOf(act.write(`${HOME}/Documents/other.md`, "create"), mode, steps)).toBe(FILE);
      expect(verdictOf(act.write(report, "delete"), mode, steps)).toBe(FOLDER);
      expect(verdictOf(act.read(report), mode, steps)).toBe(FOLDER);
      expect(verdictOf(act.command(`${HOME}/Documents`), mode, steps)).toBe(FOLDER);
    }
  });

  test("Manual: a permission for the task covers its own kind in that folder and never the internet", () => {
    const commands = [past.answered(command, folderAt(DEMO), "task")];
    expect(verdictOf(act.command(`${DEMO}/sub`), "manual", commands, IN_DEMO)).toBe("run");
    expect(verdictOf(act.command(DEMO, true), "manual", commands, IN_DEMO)).toBe(COMMAND);
    expect(verdictOf(act.write(`${DEMO}/a`), "manual", commands, IN_DEMO)).toBe(CHANGE);
    const changes = [past.answered(change, folderAt(DEMO), "task")];
    expect(verdictOf(act.write(`${DEMO}/b`, "delete"), "manual", changes, IN_DEMO)).toBe("run");
    expect(verdictOf(act.command(DEMO), "manual", changes, IN_DEMO)).toBe(COMMAND);
  });

  test("Manual: a permission given once covers no later action", () => {
    expect(verdictOf(act.command(DEMO), "manual", [past.answered(command, folderAt(DEMO), "once")], IN_DEMO)).toBe(COMMAND);
    expect(verdictOf(act.write(`${DEMO}/a`), "manual", [past.answered(change, folderAt(DEMO), "once")], IN_DEMO)).toBe(CHANGE);
  });

  test("a permission for commands, changes or the internet does not open the folder itself", () => {
    const internet: TaskAsk = { kind: "internet", folder: DEMO, lasting: false };
    for (const ask of [command, change, internet]) expect(verdictOf(act.read(`${DEMO}/a`), "auto", [past.answered(ask, folderAt(DEMO), "task")])).toBe(FOLDER);
  });

  const ALL_FOR_TASK: [string, Action, TaskMode, Partial<TaskStep>, Grant[], string][] = [
    ["a file", act.write(report), "auto", past.answered(file(report), reportScope, "once"), [], FILE],
    ["a folder", act.read(`${DEMO}/a`), "auto", past.answered({ kind: "folder", path: DEMO, cloud: false }, folderAt(DEMO), "task"), [], FOLDER],
    ["a folder allowed on the way to another card", act.read(`${DEMO}/a`), "auto", past.answered(command, folderAt(DEMO), "once", [{ kind: "folder", scope: folderAt(DEMO) }]), [], FOLDER],
    ["the internet", act.command(DEMO, true), "auto", past.answered({ kind: "internet", folder: DEMO, lasting: false }, folderAt(DEMO), "task"), IN_DEMO, "ask internet: deny/always"],
    ["changes", act.write(`${DEMO}/a`), "manual", past.answered(change, folderAt(DEMO), "task"), IN_DEMO, CHANGE],
    ["commands", act.command(DEMO), "manual", past.answered(command, folderAt(DEMO), "task"), IN_DEMO, COMMAND],
  ];
  for (const [what, action, inMode, given, grants, asked] of ALL_FOR_TASK) {
    test(`${what} allowed for the task: holds while it works, ends with its result`, () => {
      const cut = past.model(writeAnswerNote({ modelRef: "m", text: "", calls: [], problem: "cut" }));
      const working = [given, past.model(), past.tool("list_folder"), cut, past.person()];
      expect(verdictOf(action, inMode, working, grants)).toBe("run");
      const saidMeanwhile = [given, { ...past.model(), createdAt: 2 }, { ...past.person(), createdAt: 1 }];
      expect(verdictOf(action, inMode, saidMeanwhile, grants)).toBe("run");
      const refusedMeanwhile: Partial<TaskStep> = { ...past.person(), createdAt: 1, answer: "deny" };
      expect(verdictOf(action, inMode, [given, { ...past.model(), createdAt: 2 }, refusedMeanwhile, { ...past.person(), createdAt: 3 }], grants)).toBe(asked);
      const reported = [given, past.model(), past.person()];
      expect(verdictOf(action, inMode, reported, grants)).toBe(asked);
      expect(verdictOf(action, inMode, [...reported, given], grants)).toBe("run");
    });
  }

  test("a file permission ends when its folder was replaced", () => {
    expect(verdictOf(act.write(report), "auto", [past.answered(file(report), { path: report, ino: 1 }, "once")])).toBe(FILE);
  });

  test("a permission given by an earlier card of the same step still holds", () => {
    const step = past.answered({ kind: "internet", folder: DEMO, lasting: false }, folderAt(DEMO), "deny", [{ kind: "folder", scope: folderAt(DEMO) }]);
    expect(verdictOf(act.read(`${DEMO}/a`), "auto", [step])).toBe("run");
  });
});

describe("what a card says", () => {
  const cardFor = (action: Action, mode: "manual" | "auto", grants: readonly Grant[] = []) => {
    const decision = decide(action, mode, situation([], grants));
    if (decision.do !== "ask") throw new Error(`no card: ${decision.do}`);
    return { ask: decision.ask, scope: decision.scope, connectorId: decision.connectorId };
  };

  test("a command names the allowed folder, the folder it runs in and the internet", () => {
    expect(cardFor(act.command(`${DEMO}/sub`, true), "manual", IN_DEMO)).toStrictEqual({
      ask: { kind: "command", argv: ["make"], folder: DEMO, cwd: `${DEMO}/sub`, internet: true },
      scope: folderAt(DEMO),
      connectorId: null,
    });
  });

  test("a folder kept in a cloud says so; a file says whether it exists", () => {
    const cloud = `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/Notes`;
    expect(cardFor(act.list(cloud), "auto").ask).toStrictEqual({ kind: "folder", path: cloud, cloud: true });
    expect(cardFor(act.write(`${cloud}/a.md`, "create"), "auto").ask).toMatchObject({ kind: "file", exists: false, cloud: true });
    expect(cardFor(act.write(`${HOME}/Documents/a.md`), "auto").ask).toMatchObject({ kind: "file", exists: true, cloud: false });
  });

  test("a file in a folder that does not exist yet asks for the nearest folder that does", () => {
    const place = { ...filePlace(`${HOME}/Documents/new/a.md`, false), folders: folderPlace(`${HOME}/Documents`).folders };
    const write: Action = { kind: "write", place, content: { text: "", truncated: false }, diff: { text: "", truncated: false }, change: "create" };
    expect(cardFor(write, "auto").ask).toMatchObject({ kind: "folder", path: `${HOME}/Documents` });
  });

  test("a connector says why it asks", () => {
    const why = (over: Parameters<typeof act.connector>[0], mode: "manual" | "auto") => cardFor(act.connector(over), mode);
    expect(why({ destructive: true, local: true }, "auto")).toMatchObject({ ask: { why: "destructive" }, connectorId: "c1", scope: null });
    expect(why({ local: true }, "auto").ask).toMatchObject({ why: "local" });
    expect(why({}, "manual").ask).toMatchObject({ why: "manual" });
    expect(why({ choice: "ask" }, "auto").ask).toMatchObject({ why: "chosen" });
  });
});
