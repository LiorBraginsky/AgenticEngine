import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { TasksReply, type TaskRow } from "../../../contracts/src/index.js";
import { Installation, localModelSettings, waitFor, type Daemon } from "../safety-net/harness.js";
import { ScriptedModel, type ModelReply, type SeenRequest } from "../safety-net/scripted-model.js";

const isTask = (req: SeenRequest): boolean => req.messages[0]!.content.startsWith("You are doing one background task");

let model: ScriptedModel;
let inst: Installation;
let d: Daemon;

function brain(req: SeenRequest): ModelReply {
  if (req.messages.at(-1)!.role === "tool") return { text: "done" };
  if (isTask(req)) return { toolCalls: [{ name: "run_command", arguments: { argv: ["/bin/sh", "-c", "echo $$ > pid; sleep 60"], cwd: realpathSync(inst.home) } }] };
  return { toolCalls: [{ name: "task_start", arguments: { title: "Work", brief: "Run it." } }] };
}

beforeAll(async () => {
  model = new ScriptedModel(brain);
  inst = new Installation({ settings: localModelSettings(model.baseUrl) });
  d = await inst.start();
}, 40_000);

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

const list = async (): Promise<TasksReply> => TasksReply.parse((await d.api("GET", "/tasks")).body);
const taskWhen = (status: TaskRow["status"]): Promise<TaskRow> => waitFor(`the task to be ${status}`, async () => (await list()).tasks.find((t) => t.status === status));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("Bypass needs a confirmation, and choosing Auto again stops the command that runs without the sandbox", async () => {
  expect((await d.api("POST", "/tasks/mode", { mode: "bypass" })).status).toBe(400);
  expect((await list()).mode).toBe("auto");
  expect((await d.api("POST", "/tasks/mode", { mode: "bypass", confirm: true })).status).toBe(200);
  expect((await list()).mode).toBe("bypass");

  const main = await d.openMain();
  try {
    await main.turn("Start it");
  } finally {
    await main.close();
  }
  const file = join(inst.home, "pid");
  const pid = await waitFor("the command", () => (existsSync(file) && Number(readFileSync(file, "utf8"))) || undefined);
  expect(alive(pid)).toBe(true);
  expect((await d.api("POST", "/tasks/mode", { mode: "auto" })).status).toBe(200);
  await waitFor("the command to end", () => !alive(pid) || undefined);
  await taskWhen("done");
}, 40_000);
