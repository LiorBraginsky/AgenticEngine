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

test("one phrase starts tasks on three services, and an AI the person does not have starts nothing", async () => {
  const start = (title: string, model: string) => ({ name: "task_start", arguments: { title, brief: `Brief of ${title}.`, model } });
  const serve = (talks: boolean): ScriptedModel => {
    const model = new ScriptedModel((req) => {
      const asks = talks && !isTask(req) && req.messages.at(-1)!.role === "user" && req.tools.some((t) => t.name === "task_start");
      return asks ? { toolCalls: [start("One", refOf("scripted-brain")), start("Two", "Second"), start("Three", "third from here-3"), start("Four", "Mistral")] } : { text: "ok" };
    });
    cleanups.push(() => model.stop());
    return model;
  };
  const services = [serve(true), serve(false), serve(false)] as const;
  const [first, second, third] = services;
  const settings = localModelSettings(first.baseUrl, { myModels: [{ ref: refOf("scripted-brain"), name: "First" }, { ref: "openai-compat:two@here-2", name: "Second" }, { ref: "openai-compat:three@here-3", name: "Third" }] });
  const endpoint = (model: ScriptedModel) => ({ baseUrl: model.baseUrl, profile: "generic", tools: true });
  const inst = new Installation({ settings: { ...settings, endpoints: { ...(settings["endpoints"] as object), "here-2": endpoint(second), "here-3": endpoint(third) } } });
  cleanups.push(() => inst.dispose());
  const d = await inst.start();
  const rows = async (): Promise<TaskRow[]> => TasksReply.parse((await d.api("GET", "/tasks")).body).tasks;

  const main = await d.openMain();
  await main.turn("Do these on First, Second, Third and Mistral");
  await main.close();
  const askedOf = (model: ScriptedModel): string[] => model.requests.filter(isTask).map((r) => `${r.model}: ${r.messages.at(-1)!.content}`);
  await waitFor("each service to be asked", () => services.every((s) => askedOf(s).length === 1));
  expect(services.map(askedOf)).toStrictEqual([["scripted-brain: Brief of One."], ["two: Brief of Two."], ["three: Brief of Three."]]);
  const models = Object.fromEntries((await rows()).map((t) => [t.title, t.model?.name]));
  expect(models).toStrictEqual({ One: "First", Two: "Second", Three: "Third" });
  const refused = first.requests.flatMap((r) => r.messages).find((m) => m.role === "tool" && m.content.includes("Not started"));
  expect(refused!.content).toContain("not one of the user's AI models");
  await waitFor("all to end", async () => (await rows()).every((t) => t.status === "done"));
}, 60_000);

test("a pause lets a begun task finish on its AI, and after it that AI is neither given a task nor chosen to answer", async () => {
  const held = Promise.withResolvers<void>();
  cleanups.push(() => Promise.resolve(held.resolve()));
  const other = new ScriptedModel(async (req) => {
    if (req.messages.at(-1)!.role === "tool") return { text: "Done." };
    await held.promise;
    return { toolCalls: [{ name: "list_files", arguments: { path: "~" } }] };
  });
  cleanups.push(() => other.stop());
  const main = new ScriptedModel((req) => (req.messages.at(-1)!.role === "user" && req.tools.some((t) => t.name === "task_start") ? { toolCalls: [{ name: "task_start", arguments: { title: "Look", brief: "Look around.", model: "Second" } }] } : { text: "ok" }));
  cleanups.push(() => main.stop());
  const second = { ref: "openai-compat:two@here-2", name: "Second" };
  const settings = localModelSettings(main.baseUrl, { myModels: [{ ref: refOf("scripted-brain"), name: "First" }, second] });
  const inst = new Installation({ settings: { ...settings, endpoints: { ...(settings["endpoints"] as object), "here-2": { baseUrl: other.baseUrl, profile: "generic", tools: true } } } });
  cleanups.push(() => inst.dispose());
  const d = await inst.start();
  const rows = async (): Promise<TaskRow[]> => TasksReply.parse((await d.api("GET", "/tasks")).body).tasks;
  const say = async (): Promise<void> => {
    const talk = await d.openMain();
    await talk.turn("Look around on Second");
    await talk.close();
  };
  const save = async (edit: object): Promise<number> => (await d.api("PUT", "/settings", { ...(await d.api<{ settings: object }>("GET", "/settings")).body.settings, ...edit })).status;

  await say();
  await waitFor("the other AI to be asked", () => other.requests.some(isTask));
  expect(await save({ myModels: [{ ref: refOf("scripted-brain"), name: "First" }, { ...second, paused: true }] })).toBe(200);
  held.resolve();
  await waitFor("the end", async () => (await rows())[0]?.status === "done");
  const asked = other.requests.length;

  await say();
  expect(main.requests.flatMap((r) => r.messages).some((m) => m.role === "tool" && m.content.includes("The user paused this AI"))).toBe(true);
  expect(await save({ models: { brain: second.ref, fast: second.ref, memory: null } })).toBe(400);
  expect(await save({ models: { brain: refOf("scripted-brain"), fast: null, memory: second.ref } })).toBe(400);
  expect([(await rows()).length, other.requests.length]).toStrictEqual([1, asked]);
}, 60_000);
