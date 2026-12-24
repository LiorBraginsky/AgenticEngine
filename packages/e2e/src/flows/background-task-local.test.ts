import { afterEach, expect, test } from "bun:test";
import { TasksReply, type TaskRow } from "../../../contracts/src/index.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import { ENDPOINT, Installation, localModelSettings, waitFor } from "../safety-net/harness.js";
import { McpServer } from "../safety-net/mcp-server.js";
import { ScriptedModel, type SeenRequest } from "../safety-net/scripted-model.js";

const MANY = Array.from({ length: 40 }, (_, i) => ({
  name: `tool_${i}`,
  description: `Does thing ${i} in the workspace. ${"It takes a page and gives back what changed. ".repeat(8)}`,
  inputSchema: { type: "object", properties: { page: { type: "string", description: "The page to work on." } }, required: ["page"] },
}));
const isTask = (req: SeenRequest): boolean => req.messages[0]!.content.startsWith("You are doing one background task");

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

function inFrontOf(target: string, change: (path: string, body: string, pass: () => Promise<Response>) => Promise<Response> | Response): string {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const body = await req.text();
      return change(pathname, body, () => fetch(new URL(pathname, target), { method: req.method, headers: { "content-type": "application/json" }, ...(body === "" ? {} : { body }) }));
    },
  });
  cleanups.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

test("tasks on a local model that is asked about its tools go on after a restart and with another model, also with a large connector; one whose connection is gone says so", async () => {
  let thinking = Promise.withResolvers<void>();
  cleanups.push(() => Promise.resolve(thinking.resolve()));
  const model = new ScriptedModel(async (req) => {
    if (isTask(req)) {
      await thinking.promise;
      return { text: "Bear is cheaper." };
    }
    if (req.messages.at(-1)!.role === "tool" || !req.tools.some((t) => t.name === "task_start")) return { text: "ok" };
    return { toolCalls: [{ name: "task_start", arguments: { title: "Compare", brief: "Compare two note apps." } }] };
  });
  cleanups.push(() => model.stop());
  const asked: string[] = [];
  const local = inFrontOf(model.baseUrl, (path, body, pass) => {
    if (path !== "/api/show") return pass();
    asked.push((JSON.parse(body) as { model: string }).model);
    return Response.json({ capabilities: ["completion", "tools"] });
  });
  const mcp = new McpServer();
  cleanups.push(() => mcp.stop());
  const large = inFrontOf(mcp.url, (_path, body, pass) => {
    const { id, method } = JSON.parse(body === "" ? "{}" : body) as { id?: number; method?: string };
    return method === "tools/list" ? Response.json({ jsonrpc: "2.0", id, result: { tools: MANY } }) : pass();
  });
  const inst = new Installation({
    settings: { ...localModelSettings(`${local}/v1`), endpoints: { [ENDPOINT]: { baseUrl: `${local}/v1`, profile: "ollama" } } },
    connectors: {
      version: 1,
      connectors: [{ id: "workspace", name: "Workspace", enabled: true, source: "manual", transport: { type: "http", url: `${large}/mcp`, headers: {} }, tools: {} }],
    },
    env: { AGENTIC_MODEL_TOOLS: "" },
  });
  cleanups.push(() => inst.dispose());
  let d = await inst.start();
  await waitFor("the connector to be ready", async () => (await d.api<{ connectors: { status: string }[] }>("GET", "/connectors")).body.connectors[0]?.status === "ready", 15_000);
  await waitFor("the model to be asked", () => asked.length > 0);

  const tasksAsked = (): SeenRequest[] => model.requests.filter(isTask);
  const rowWhen = (status: TaskRow["status"]): Promise<TaskRow> =>
    waitFor(`the task to be ${status}`, async () => TasksReply.parse((await d.api("GET", "/tasks")).body).tasks.find((t) => t.status === status));
  const main = await d.openMain();
  await main.turn("Compare them in the background");
  await main.close();
  expect(requestOfTurn(model.requests, "Compare them in the background").tools.filter((t) => t.name.startsWith("workspace__"))).toHaveLength(40);
  await waitFor("the task's model to be asked", () => tasksAsked().length === 1);
  const offered = tasksAsked()[0]!.tools.map((t) => t.name);
  expect(offered).toEqual(expect.arrayContaining(["write_file", "web_search", "workspace__tool_0"]));
  expect(JSON.stringify(tasksAsked()[0]!.tools).length).toBeLessThan(18_000);
  expect(tasksAsked()[0]!.messages[0]!.content).toContain("more tools than you see here");
  expect(offered).not.toContain("workspace__tool_39");

  d = await inst.restart();
  await waitFor("the task's model to be asked again", () => tasksAsked().length === 2);
  const { id } = await rowWhen("working");
  expect((await d.api("POST", `/tasks/${id}/stop`, {})).status).toBe(200);
  thinking.resolve();
  thinking = Promise.withResolvers<void>();
  thinking.resolve();
  expect((await d.api("POST", `/tasks/${id}/continue`, { model: "nobody:x" })).body).toStrictEqual({ error: "unknown_model" });
  expect((await d.api("POST", `/tasks/${id}/continue`, { model: `openai-compat:another@${ENDPOINT}` })).status).toBe(200);
  expect((await rowWhen("done")).resultLine).toBe("Bear is cheaper.");
  expect(tasksAsked().at(-1)!.model).toBe("another");
  expect(asked).toContain("another");

  const { settings } = (await d.api<{ settings: Record<string, unknown> }>("GET", "/settings")).body;
  const renamed = { ...settings, endpoints: { renamed: { baseUrl: `${local}/v1`, profile: "ollama" } }, models: { brain: "openai-compat:scripted-brain@renamed", fast: null, memory: null } };
  expect((await d.api("PUT", "/settings", renamed)).status).toBe(200);
  expect((await d.api("POST", `/tasks/${id}/message`, { text: "And the price?" })).status).toBe(200);
  expect((await rowWhen("failed")).reason).toBe("connection");
}, 60_000);
