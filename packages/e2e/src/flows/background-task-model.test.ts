import { afterEach, expect, test } from "bun:test";
import { TasksReply, type TaskRow } from "../../../contracts/src/index.js";
import { ENDPOINT, Installation, localModelSettings, waitFor } from "../safety-net/harness.js";
import { ScriptedModel, type SeenRequest } from "../safety-net/scripted-model.js";

const refOf = (model: string): string => `openai-compat:${model}@${ENDPOINT}`;
const isTask = (req: SeenRequest): boolean => req.messages[0]!.content.startsWith("You are doing one background task");

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

test("a task keeps its AI when another one is chosen for the conversation, also over a restart, and a missing key is not called refused", async () => {
  let held = Promise.withResolvers<void>();
  cleanups.push(() => Promise.resolve(held.resolve()));
  const model = new ScriptedModel(async (req) => {
    if (isTask(req)) {
      if (req.messages.at(-1)!.role === "tool") return { text: "Bear is cheaper." };
      await held.promise;
      return { toolCalls: [{ name: "list_files", arguments: { path: "~" } }] };
    }
    if (req.messages.at(-1)!.role === "tool" || !req.tools.some((t) => t.name === "task_start")) return { text: "ok" };
    return { toolCalls: [{ name: "task_start", arguments: { title: "Compare", brief: "Compare two note apps." } }] };
  });
  cleanups.push(() => model.stop());
  const inst = new Installation({ settings: localModelSettings(model.baseUrl, { myModels: [{ ref: refOf("scripted-brain"), name: "First" }] }) });
  cleanups.push(() => inst.dispose());
  let d = await inst.start();
  const row = async (): Promise<TaskRow> => TasksReply.parse((await d.api("GET", "/tasks")).body).tasks[0]!;
  const asked = (): string[] => model.requests.filter(isTask).map((r) => r.model);

  const main = await d.openMain();
  await main.turn("Compare them in the background");
  await main.close();
  await waitFor("the task's model to be asked", () => asked().length === 1);
  const { settings } = (await d.api<{ settings: { models: object } }>("GET", "/settings")).body;
  expect((await d.api("PUT", "/settings", { ...settings, models: { ...settings.models, brain: refOf("second") } })).status).toBe(200);
  expect((await row()).model).toMatchObject({ ref: refOf("scripted-brain"), name: "First", local: true });

  d = await inst.restart();
  await waitFor("the task's model to be asked again", () => asked().length === 2);
  held.resolve();
  const { id } = await waitFor("the end", async () => ((await row()).status === "done" ? row() : undefined));
  expect(new Set(asked())).toStrictEqual(new Set(["scripted-brain"]));

  held = Promise.withResolvers<void>();
  expect((await d.api("POST", `/tasks/${id}/message`, { text: "And the price?" })).status).toBe(200);
  expect((await d.api("POST", `/tasks/${id}/stop`, {})).status).toBe(200);
  expect((await d.api("POST", `/tasks/${id}/continue`, { model: "anthropic:claude-sonnet-5-5" })).status).toBe(200);
  const failed = await waitFor("the failure", async () => ((await row()).status === "failed" ? row() : undefined));
  expect(failed).toMatchObject({ reason: "connection", model: { name: "Claude Sonnet 5.5", service: "Anthropic" } });
}, 60_000);
