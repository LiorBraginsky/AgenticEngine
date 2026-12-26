import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ConversationReply, Outbox, TasksReply, TaskViewReply, type TaskRow } from "../../../contracts/src/index.js";
import { openDb } from "../../../kernel/src/index.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import { Installation, localModelSettings, waitFor, type Daemon } from "../safety-net/harness.js";
import { McpServer } from "../safety-net/mcp-server.js";
import { ScriptedModel, type ModelReply, type SeenRequest } from "../safety-net/scripted-model.js";

const REPORT = "Bear is cheaper. https://bear.example/";
const WORDS = "Bear came out cheaper. I saved the report.";
const TASK_TOOLS = ["task_start", "task_message", "task_stop", "task_read", "task_find"];

const isTask = (req: SeenRequest): boolean => req.messages[0]!.content.startsWith("You are doing one background task");

const isNews = (req: SeenRequest): boolean => req.messages[0]!.content.includes("Background tasks that the user gave you have ended");

let taskModel: Promise<void> | undefined;
let newsModel: Promise<void> | undefined;

async function brain(req: SeenRequest): Promise<ModelReply> {
  if (isNews(req) || req.messages.at(-1)!.content.includes("meanwhile")) await newsModel;
  if (isNews(req)) return { text: WORDS };
  if (isTask(req)) await taskModel;
  const last = req.messages.at(-1)!;
  const send = req.tools.find((t) => t.name.endsWith("send_message"));
  if (isTask(req) && send && req.messages[1]!.content.includes("message to Dana")) {
    return last.role === "tool" ? { text: last.content } : { toolCalls: [{ name: send.name, arguments: { to: "Dana", text: "Bear is cheaper." } }] };
  }
  if (isTask(req) && req.messages[1]!.content.includes("Engine's folder")) {
    return last.role === "tool" ? { text: last.content } : { toolCalls: [{ name: "write_file", arguments: { path: "~/data/notes.txt", content: "x" } }] };
  }
  if (isTask(req)) return last.role === "tool" ? { text: "Bear is cheaper. The report is in ~/Documents/report.md." } : { toolCalls: [{ name: "write_file", arguments: { path: "~/Documents/report.md", content: REPORT } }] };
  const asked = req.messages.findLast((m) => m.role === "user")!.content;
  const done = req.messages.slice(req.messages.findLastIndex((m) => m.role === "user")).filter((m) => m.role === "tool").length;
  const steps: ModelReply[] = [];
  const lookUp = req.tools.find((t) => t.name.endsWith("look_up"));
  if (asked.includes("notebook") && lookUp) steps.push({ toolCalls: [{ name: lookUp.name, arguments: { topic: "apps" } }] });
  if (asked.includes("background")) steps.push({ toolCalls: [{ name: "task_start", arguments: { title: asked, brief: asked.startsWith("Tell") ? "Send a message to Dana." : asked.startsWith("Write") ? "Write into Engine's folder." : "Compare two note apps and save a report." } }] });
  if (asked.includes("result")) steps.push({ toolCalls: [{ name: "task_read", arguments: { task: "Compare in the background" } }] });
  if (asked.includes("Where is")) steps.push({ toolCalls: [{ name: "task_find", arguments: { query: "report" } }] });
  return steps[done] ?? { text: last.role === "tool" ? `Tool said: ${last.content}` : "ok" };
}

let model: ScriptedModel;
let mcp: McpServer;
let inst: Installation;
let d: Daemon;

beforeAll(async () => {
  model = new ScriptedModel(brain);
  mcp = new McpServer();
  inst = new Installation({
    settings: localModelSettings(model.baseUrl),
    connectors: {
      version: 1,
      connectors: [{ id: "notebook", name: "Notebook", enabled: true, source: "manual", transport: { type: "http", url: mcp.url, headers: {} }, tools: {} }],
    },
  });
  mkdirSync(join(inst.home, "Documents"));
  d = await inst.start();
  await notebookReady();
}, 40_000);

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
  await mcp?.stop();
});

const notebookReady = (): Promise<unknown> =>
  waitFor("the connector to be ready", async () => (await d.api<{ connectors: { status: string }[] }>("GET", "/connectors")).body.connectors[0]?.status === "ready", 15_000);

async function say(...texts: string[]): Promise<string> {
  const main = await d.openMain();
  try {
    let answer = "";
    for (const text of texts) answer = (await main.turn(text)).text;
    return answer;
  } finally {
    await main.close();
  }
}

const rows = async (): Promise<TaskRow[]> => TasksReply.parse((await d.api("GET", "/tasks")).body).tasks;
const rowWhen = (title: string, status: TaskRow["status"]): Promise<TaskRow> =>
  waitFor(`"${title}" to be ${status}`, async () => (await rows()).find((t) => t.title === title && t.status === status));
const answerCard = async ({ id, card }: TaskRow, answer: string): Promise<number> => (await d.api("POST", `/tasks/${id}/answer`, { n: card!.n, hash: card!.hash, answer })).status;
const conversation = async (): Promise<string[]> => ConversationReply.parse((await d.api("GET", "/memory/conversation")).body).messages.map((m) => m.content);
const toldOf = (title: string): Promise<unknown> =>
  waitFor(`Engine to tell of "${title}"`, async () => model.requests.some((r) => isNews(r) && r.messages[1]!.content.includes(title)) && (await conversation())[0] === WORDS);
const doneAndTold = async (title: string): Promise<TaskRow> => {
  const done = await rowWhen(title, "done");
  await toldOf(title);
  return done;
};
const news = async (): Promise<string[]> => Outbox.parse((await d.api("GET", "/proactive?after=0")).body).items.map((i) => i.text);

test("a task asked for in the conversation saves its file after the person's yes, also over a restart", async () => {
  const title = "Compare in the background";
  const file = join(realpathSync(inst.home), "Documents/report.md");
  expect(await say(title)).toContain('"state":"working"');

  const waiting = await rowWhen(title, "waiting");
  expect(waiting.card!.ask).toStrictEqual({ kind: "file", path: file, exists: false, cloud: false, content: { text: REPORT, truncated: false } });
  expect(await news()).toStrictEqual([`“${title}” needs your answer`]);
  await say("hello there");
  expect(requestOfTurn(model.requests, "hello there").messages[0]!.content).toContain(`"${title}": waiting for the user's answer on its card`);

  d = await inst.restart();
  expect(existsSync(file)).toBe(false);
  expect((await rowWhen(title, "waiting")).card).toStrictEqual(waiting.card);
  expect(await answerCard(waiting, "once")).toBe(200);

  const done = await rowWhen(title, "done");
  expect(readFileSync(file, "utf8")).toBe(REPORT);
  expect(done.resultLine).toBe("Bear is cheaper. The report is in ~/Documents/report.md.");
  await waitFor("Engine to tell of the ended task", async () => (await news()).includes(WORDS));
  await say("anything new?");
  expect(requestOfTurn(model.requests, "anything new?").messages[0]!.content).toContain(`"${title}": done`);
  const after = requestOfTurn(model.requests, "anything new?").messages;
  expect(after.slice(1).map((m) => m.role)).toStrictEqual(after.slice(1).map((_, i) => (i % 2 === 0 ? "user" : "assistant")));
  expect(after.at(-2)!.content).toContain(WORDS);
  const view = TaskViewReply.parse((await d.api("GET", `/tasks/${done.id}`)).body);
  expect(view.steps.map((s) => s.tool ?? s.kind)).toStrictEqual(["user", "model", "write_file", "model"]);
  expect(view.file).toStrictEqual({ name: "report.md", opens: true });

  expect(await say("What is the result?")).toContain("Bear is cheaper.");
  expect(requestOfTurn(model.requests, "What is the result?").messages[0]!.content).not.toContain("Open background tasks");
  expect(await say("Where is the file?")).toContain(JSON.stringify([file]));
}, 60_000);

test("a task's model sees only the brief and the task's own tools", () => {
  const seen = model.requests.find(isTask)!;
  expect(seen.messages.slice(1).map((m) => m.content)).toStrictEqual(["Compare two note apps and save a report."]);
  expect(seen.messages[0]!.content).not.toContain("remember");
  expect(seen.messages[0]!.content).not.toContain("more tools than you see here");
  expect(seen.tools.map((t) => t.name)).toStrictEqual(["list_files", "read_file", "write_file", "read_result", "read_page", "run_command", "web_search", "notebook__look_up", "notebook__send_message"]);
});

test.each([
  ["in the same turn", ["Read my notebook, then compare in the background"]],
  ["in the turn before", ["Read my notebook", "ok, do it in the background"]],
])("a task asked for after outside text %s runs nothing before the person's yes", async (_when, said) => {
  const before = model.requests.filter(isTask).length;
  expect(await say("hello", ...said)).toContain("waiting for the user's answer on its card");
  const waiting = await rowWhen(said.at(-1)!, "waiting");
  expect(waiting.card!.ask).toStrictEqual({ kind: "start", starts: "task", text: "Compare two note apps and save a report.", folder: null });
  expect(await answerCard(waiting, "deny")).toBe(200);
  await rowWhen(waiting.title, "stopped");
  expect(model.requests.filter(isTask)).toHaveLength(before);
}, 30_000);

test("a restart between the outside text and the task does not skip the person's yes", async () => {
  await say("Read my notebook");
  d = await inst.restart();
  await notebookReady();
  expect(await say("yes, now in the background")).toContain("waiting for the user's answer on its card");
  expect(await say("hello", "and one more in the background")).toContain('"state":"working"');
}, 60_000);

test("Engine tells of a task after a turn that began meanwhile, and a task asked for right after it waits for the person's yes", async () => {
  const thinking = Promise.withResolvers<void>();
  newsModel = thinking.promise;
  try {
    const waiting = await rowWhen("and one more in the background", "waiting");
    expect(await answerCard(waiting, "once")).toBe(200);
    await waitFor("the news to be asked for", () => model.requests.some((r) => isNews(r) && r.messages[1]!.content.includes('"state":"done"') && r.messages[1]!.content.includes(waiting.title)));
    const main = await d.openMain();
    try {
      const turn = main.turn("hello meanwhile");
      await waitFor("the turn to begin", () => model.requests.some((r) => r.messages.at(-1)!.content.includes("hello meanwhile")));
      thinking.resolve();
      await turn;
    } finally {
      await main.close();
    }
    await toldOf(waiting.title);
    expect((await conversation()).slice(0, 3)).toStrictEqual([WORDS, "ok", "hello meanwhile"]);
  } finally {
    thinking.resolve();
    newsModel = undefined;
  }
  expect(await say("one after the news in the background")).toContain("waiting for the user's answer on its card");
}, 30_000);

test("a task that was working when Engine quit goes on after the next start", async () => {
  const title = "Slow in the background";
  const thinking = Promise.withResolvers<void>();
  taskModel = thinking.promise;
  const asked = model.requests.filter(isTask).length;
  try {
    await say("hello", title);
    await waitFor("the task's model to be asked", () => model.requests.filter(isTask).length > asked);
    d = await inst.restart();
    await waitFor("the task's model to be asked again", () => model.requests.filter(isTask).length > asked + 1);
    expect((await rowWhen(title, "working")).doing).toBeNull();
  } finally {
    thinking.resolve();
    taskModel = undefined;
  }
  expect(await answerCard(await rowWhen(title, "waiting"), "once")).toBe(200);
  expect((await doneAndTold(title)).cost).toStrictEqual({ usd: 0, unknownCalls: 0 });
}, 60_000);

test("in Auto a task uses a connector of the person at once; Manual, from the next step on and over a restart, asks until Always allow", async () => {
  const sent = (): number => mcp.calls.filter((c) => c.name === "send_message").length;
  await say("hello", "Tell Dana in the background");
  expect((await doneAndTold("Tell Dana in the background")).resultLine).toContain("From the connector Notebook.");
  expect(sent()).toBe(1);

  const thinking = Promise.withResolvers<void>();
  taskModel = thinking.promise;
  try {
    await say("hello", "Tell Dana slowly in the background");
    expect((await d.api("POST", "/tasks/mode", { mode: "manual" })).body).toStrictEqual({ mode: "manual", allowedFolders: 0 });
  } finally {
    thinking.resolve();
    taskModel = undefined;
  }
  expect(await answerCard(await rowWhen("Tell Dana slowly in the background", "waiting"), "deny")).toBe(200);
  await doneAndTold("Tell Dana slowly in the background");
  expect(sent()).toBe(1);

  d = await inst.restart();
  await notebookReady();
  expect((await d.api<{ mode: string }>("GET", "/tasks")).body.mode).toBe("manual");
  await say("hello", "Tell Dana again in the background");
  const waiting = await rowWhen("Tell Dana again in the background", "waiting");
  expect(waiting.card!.ask).toMatchObject({ kind: "connector", connector: "Notebook", tool: "send_message", why: "manual" });
  expect(sent()).toBe(1);
  expect(await answerCard(waiting, "always")).toBe(200);
  await doneAndTold(waiting.title);

  await say("hello", "Tell Dana once more in the background");
  await doneAndTold("Tell Dana once more in the background");
  expect(sent()).toBe(3);
  await d.api("POST", "/tasks/mode", { mode: "auto" });
}, 60_000);

test("a task cannot write into the folder of Engine, reached under another name too", async () => {
  symlinkSync(inst.dataDir, join(inst.home, "data"));
  const title = "Write in the background";
  await say("hello", title);
  expect((await doneAndTold(title)).card).toBeNull();
  expect(existsSync(join(inst.dataDir, "notes.txt"))).toBe(false);
}, 30_000);

test("the turn after a harmless one starts at once", async () => {
  expect(await say("Read my notebook", "hello", "again in the background")).toContain('"state":"working"');
}, 30_000);

test("with a database of a newer Engine there are no task routes, tools or words in the prompt", async () => {
  await inst.stop();
  const db = openDb(join(inst.dataDir, "memory.sqlite"));
  db.exec("PRAGMA user_version = 2");
  db.close();
  d = await inst.start();
  await say("good morning");
  const last = requestOfTurn(model.requests, "good morning");
  expect(last.tools.filter((t) => TASK_TOOLS.includes(t.name))).toStrictEqual([]);
  expect(last.messages[0]!.content).not.toContain("background task");
  expect((await d.api("GET", "/tasks")).status).toBe(404);
}, 40_000);
