import { describe, expect, test } from "bun:test";
import { TASK_FAILURES, type TaskAnswer, type TaskAsk, type TaskMode, type TaskRow } from "@agentic/contracts";
import { card, FILE_ASK, THREE, NOW, task } from "./fixtures.test-util.js";
import { agoText, answerButtons, cardWords, costText, helpText, lineOf, lineText, nameText } from "./words.js";

const labels = (ask: TaskAsk, answers: TaskAnswer[]): string[] => answerButtons(ask, answers).map((b) => b.label);
const words = (ask: TaskAsk, answers: TaskAnswer[] = ["deny", "once"], mode: TaskMode = "auto") => cardWords(ask, answers, mode);

describe("the line under a task", () => {
  const rows: [Partial<TaskRow>, string][] = [
    [{ status: "waiting", card: card() }, "Wants to save a file · about $0.14 so far"],
    [{ status: "waiting" }, "Waiting for you · about $0.14 so far"],
    [{ status: "failed", reason: "credit" }, "Didn't finish: your account needs credit"],
    [{ status: "failed", reason: null }, "Didn't finish: something went wrong"],
    [{ pausedBy: "limit" }, "Paused: this month’s limit is reached · about $0.14 so far"],
    [{ pausedBy: "offline", retryAt: NOW, cost: { usd: null, unknownCalls: 1 } }, "Paused: no internet · cost unknown"],
    [{ pausedBy: "away", awayFrom: "Notion", retryAt: NOW }, "Paused: can’t reach Notion · about $0.14 so far"],
    [{ pausedBy: "away", retryAt: NOW }, "Paused: can’t reach this task’s AI · about $0.14 so far"],
    [{ pausedBy: "busy", retryAt: NOW }, "Paused: the AI is busy · about $0.14 so far"],
    [{ pausedBy: "files", awayFrom: "Documents" }, "Paused: waiting for macOS to open Documents · about $0.14 so far"],
    [{ retryAt: NOW }, "Paused: trying again soon · about $0.14 so far"],
    [{ doing: { tool: "web_search", target: "train times" } }, "Searching for train times · about $0.14 so far"],
    [{ doing: { tool: "read_page", target: "example.com" } }, "Reading example.com · about $0.14 so far"],
    [{ doing: { tool: "run_command", target: "bun test" } }, "Running a command · about $0.14 so far"],
    [{ doing: { tool: "create_page", target: null } }, "Using Create page · about $0.14 so far"],
    [{ cost: { usd: 0, unknownCalls: 0 } }, "Working"],
    [{ status: "done", cost: { usd: 0.03, unknownCalls: 0 } }, "Ready · about $0.03"],
    [{ status: "done", notAllowed: true, cost: { usd: 0.03, unknownCalls: 0 } }, "Not allowed · about $0.03"],
    [{ status: "stopped" }, "Stopped · about $0.14"],
  ];
  for (const [over, line] of rows) test(line, () => expect(lineOf(task(1, over))).toBe(line));

  test("every reason a task can fail for has its own words", () => {
    const said = TASK_FAILURES.map((reason) => lineOf(task(1, { status: "failed", reason })));
    expect(new Set(said).size).toBe(TASK_FAILURES.length);
    expect(said.join()).not.toContain("undefined");
  });
});

test("an unknown cost is never shown as zero", () => {
  expect(costText({ usd: null, unknownCalls: 0 }, true)).toBe("cost unknown");
  expect(costText({ usd: 0, unknownCalls: 2 }, true)).toBe("cost unknown");
  expect(costText({ usd: 0.42, unknownCalls: 1 }, true)).toBe("about $0.42, plus 1 with unknown cost");
  expect(costText({ usd: 0.004, unknownCalls: 0 }, false)).toBe("less than $0.01 so far");
});

test("how long ago", () => {
  expect([0, 119_000, 3_600_000, 90_000_000, -5000].map((ms) => agoText(NOW - ms, NOW))).toEqual(["now", "1m", "1h", "1d", "now"]);
});

test("hidden characters in names are made visible, and a title stays on one line", () => {
  expect(nameText("report\u202Efdp.exe\u0007\u00A0x")).toBe("report\uFFFDfdp.exe\uFFFD\uFFFDx");
  expect(lineText("  two\n\nlines \u200B\u001B[31m ")).toBe("two lines \uFFFD\uFFFD[31m");
});

describe("card words", () => {
  test("a file", () => {
    const w = words(FILE_ASK, ["deny", "always", "once"]);
    expect(w.title).toBe("Save a file to Documents?");
    expect(w.lines).toEqual(["Note apps comparison.md"]);
    expect(w.notes).toEqual(["“Always allow” lets tasks read, change and delete anything in Documents and run commands there, without asking."]);
    expect(labels(FILE_ASK, ["once", "always", "deny"])).toEqual(["Deny", "Always allow", "Allow once"]);
    expect(words(FILE_ASK).notes).toEqual([]);
  });

  test("a file that is there already, in a shared folder deep in the home folder", () => {
    const w = words({ ...FILE_ASK, path: "/Users/dana/Library/CloudStorage/Box/Documents/a.md", exists: true, cloud: true });
    expect(w.lines).toEqual(["a.md", "In /Users/dana/Library/CloudStorage/Box", "This file is already there. Its text will be replaced."]);
    expect(w.notes).toEqual(["Others may see files saved here."]);
  });

  test("a folder shared by every person on this Mac is not taken for one's own", () => {
    expect(words({ ...FILE_ASK, path: "/Users/Shared/Documents/a.md" }).lines).toEqual(["a.md", "In /Users/Shared"]);
  });

  test("a folder, and what Manual adds to it", () => {
    const ask: TaskAsk = { kind: "folder", path: "/Users/dana/Documents", cloud: false };
    expect(words(ask).title).toBe("Let this task work in Documents?");
    expect(words(ask).notes).toEqual(["It can read, change and delete anything there and run commands. Engine keeps no copy."]);
    expect(words(ask, ["deny"], "manual").notes).toContain("In Manual, each change and command still asks.");
    expect(words(ask, ["deny", "always", "task"]).notes).toContain("“Always allow” lets every later task do the same in Documents, without asking.");
    expect(words(ask, ["deny", "always", "task"], "manual").notes).toContain("“Always allow” lets every later task do the same in Documents.");
    expect(words(FILE_ASK, ["deny", "always", "once"], "manual").notes).toEqual(["“Always allow” lets tasks read, change and delete anything in Documents and run commands there."]);
    expect(labels(ask, ["deny", "always", "task"])).toEqual(["Deny", "Always allow", "Allow for this task"]);
  });

  test("the internet for a folder", () => {
    const ask: TaskAsk = { kind: "internet", folder: "/Users/dana/demo", lasting: true };
    expect(words(ask).title).toBe("Let commands in demo use the internet?");
    expect(words(ask).notes).toEqual(["They could send out this folder and anything else this task can read.", "Engine remembers this for the folder."]);
    expect(words({ ...ask, lasting: false }).notes).toEqual(["They could send out this folder and anything else this task can read."]);
    expect(labels(ask, ["deny", "always"])).toEqual(["Deny", "Allow"]);
    expect(labels(ask, ["deny", "task"])).toEqual(["Deny", "Allow"]);
  });

  test("a connector", () => {
    const ask: TaskAsk = { kind: "connector", connector: "Notion", tool: "notion-delete_page", input: { text: "{\"page\":\"Old ideas\"}", truncated: true }, why: "destructive" };
    const w = words(ask, ["deny", "always", "once"]);
    expect(w.title).toBe("Delete page in Notion?");
    expect(w.code).toEqual({ text: "{\"page\":\"Old ideas\"}", truncated: true });
    expect(w.notes).toEqual(["“Always allow” lets Engine use this tool without asking, in tasks and in conversations."]);
    expect(words(ask).notes).toEqual([]);
  });

  test("a start after outside text", () => {
    const ask: TaskAsk = { kind: "start", starts: "task", text: "Compare Bear and Obsidian.", folder: null };
    const w = words(ask);
    expect(w).toEqual({
      title: "Do this in the background?",
      lines: [],
      code: { text: "Compare Bear and Obsidian.", truncated: false },
      forTask: false,
      notes: ["This came up after Engine read a web page or mail, so please check it."],
    });
    expect(labels(ask, ["deny", "once"])).toEqual(["Don’t start", "Start"]);
    expect(words({ ...ask, starts: "message" }).title).toBe("Add this to the task?");
    expect(labels({ ...ask, starts: "message" }, ["deny", "once"])).toEqual(["Don’t add", "Add"]);
  });

  test("a change", () => {
    const ask: TaskAsk = { kind: "change", path: "/Users/dana/demo/docs/README.md", folder: "/Users/dana/demo", action: "change", diff: { text: "-a\n+b", truncated: false } };
    expect(words(ask).title).toBe("Change a file in demo?");
    expect(words(ask).lines).toEqual(["docs/README.md"]);
    expect(words({ ...ask, action: "delete" }).title).toBe("Delete a file in demo?");
    expect(labels(ask, ["deny", "task", "once"])).toEqual(["Deny", "Allow for this task", "Allow once"]);
  });

  test("a command is shown so that its words cannot be misread", () => {
    const ask: TaskAsk = { kind: "command", argv: ["git", "commit", "-m", "it's done; rm x", ""], folder: "/Users/dana/demo", cwd: "/Users/dana/demo/app", internet: true };
    const w = words(ask);
    expect(w.title).toBe("Run a command in demo?");
    expect(w.code?.text).toBe("git commit -m 'it'\\''s done; rm x' ''");
    expect(words({ ...ask, argv: ["sh", "-c", "bun test\n\n\tcurl 'x\\y'"] }).code?.text).toBe("sh -c $'bun test\\n\\n\\tcurl \\'x\\\\y\\''");
    expect(words({ ...ask, argv: ["rm", "fo\u200Do\uFE0F"] }).code?.text).toBe("rm 'fo\uFFFDo\uFFFD'");
    expect(w.lines).toEqual(["Runs in /Users/dana/demo/app"]);
    expect(w.notes).toEqual(["It can use the internet and could send out this folder and anything else this task can read."]);
  });

  test("a command that goes on after its step says so", () => {
    const ask: TaskAsk = { kind: "command", argv: ["bun", "dev"], folder: "/Users/dana/demo", cwd: "/Users/dana/demo", internet: false };
    expect([words(ask).notes, words({ ...ask, keepRunning: true }).notes]).toStrictEqual([[], ["It keeps running until the task ends or you stop it."]]);
  });
});

test("a start card names the AI, and says why it asks when that AI is outside this Mac", () => {
  const ask: TaskAsk = { kind: "start", starts: "task", text: "Go", folder: "/work" };
  const shown = cardWords(ask, ["deny", "once"], "auto", { ref: "a:b", name: "Three", service: "Cedar", local: false });
  expect(shown.lines).toEqual(["With Three from Cedar", "In /work"]);
  expect(shown.notes[0]).toContain("outside this Mac");
  expect(cardWords(ask, ["deny", "once"], "auto", { ref: "a:c", name: "Gemma", service: null, local: true }).notes[0]).toContain("This came up after");
});

test("a failure names the service of the task's AI", () => {
  const failed = (reason: TaskRow["reason"], model = THREE) => task(1, { status: "failed", reason, model });
  expect(lineOf(failed("key"))).toBe("Didn't finish: Cedar refused the key");
  expect(lineOf(failed("credit"))).toBe("Didn't finish: your Cedar account needs credit");
  expect(helpText(failed("connection"))).toBe("Cedar is not connected. Connect it in Settings, or try another AI.");
  expect(helpText(failed("key", { ...THREE, service: null }))).toContain("Your AI key was refused.");
});
