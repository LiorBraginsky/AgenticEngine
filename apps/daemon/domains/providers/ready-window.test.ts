import { beforeEach, expect, test } from "bun:test";
import type { ApprovalGatePort, ConnectorToolPort } from "../connectors/index.js";
import { PendingApprovals, Work } from "../connectors/index.js";
import type { ModelClient, ModelEvent } from "../models/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";

const DONE = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
const WINDOW = "1-4 button Next";
const TOOL = { inputSchema: { type: "object" }, modelVisible: true, conversationOnly: true } as const;

const FIVE_MINUTES = 5 * 60_000;

let order: string[];
let maySee: boolean;
let work: Work;
let reads: () => Promise<unknown>;
let answer: PromiseWithResolvers<boolean>;
let ended: () => void;
let onModel: (round: number) => void | Promise<void>;
let says: (sawWindow: boolean) => ModelEvent[];

beforeEach(() => {
  [order, work, answer, onModel, ended] = [[], new Work(), Promise.withResolvers<boolean>(), () => undefined, () => undefined];
  maySee = true;
  reads = async () => ({ content: [{ type: "text", text: WINDOW }], isError: false });
  says = () => [{ type: "tool_call", call: { id: "1", name: "mac__press", input: { element: "1-4" } } }, DONE("tool_use")];
});

async function turn(allowed = true, turnKept?: () => Promise<boolean>) {
  if (allowed) work.allow("t", "mac", undefined);
  let round = 0;
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req, signal) {
      const last = req.messages.at(-1)!;
      const sawWindow = last.role === "user" && last.content.includes(WINDOW);
      order.push(last.role === "tool" ? "model after a tool" : sawWindow ? "model with the window" : "model without it");
      const aborted = new Promise<"aborted">((resolve) => signal?.addEventListener("abort", () => resolve("aborted")));
      if ((await Promise.race([Promise.resolve(onModel(++round)), aborted])) === "aborted") return yield { type: "error", kind: "unavailable", detail: "aborted" };
      if (last.role !== "tool") {
        for (const event of says(sawWindow)) {
          yield event;
          if (event.type === "done" && sawWindow) ended();
        }
        return;
      }
      yield { type: "text", delta: "Done." };
      yield DONE("end");
    },
  };
  const approvals: ApprovalGatePort = {
    pending: new PendingApprovals(),
    work,
    takeAnswered: () => undefined,
    maySee: () => maySee,
    askedFor: { work: () => (order.push("question"), answer.promise), sending: async () => true },
    run: async ({ toolName }) => (order.push(toolName), { ok: true, result: { content: [{ type: "text", text: "Pressed." }], isError: false } }),
  };
  const port: ConnectorToolPort = {
    hasEnabledConnectors: () => true,
    listTools: async () => [{ connectorId: "mac", connectorName: "Mac", wholeWork: { ask: "Control?", note: "" }, tools: [{ ...TOOL, name: "read_window", readOnly: true, policy: "auto" }, { ...TOOL, name: "press", readOnly: false, policy: "ask" }] }],
    callTool: async (_id, name) => (order.push(name), reads()),
    readResource: async () => ({}),
    approvals,
  };
  const said: string[] = [];
  const provider = createLlmAgentProvider({ id: "llm", model, connectorToolPort: port });
  const result = await provider.advance(undefined, { type: "session_start", trigger: "user", text: "press Next", client_session_id: "c" }, { threadId: "t", ...(turnKept ? { turnKept } : {}), onReplyText: (e) => void (e.type === "delta" && (said.push(e.text), order.push("words"))) });
  return { result, said };
}

test("while work is allowed the model gets the window with the request, and its press waits for the yes", async () => {
  ended = () => (order.push("yes"), answer.resolve(true));
  const { result } = await turn();
  expect(result.ok && result.finalText).toBe("Done.");
  expect(order).toEqual(["question", "read_window", "model with the window", "yes", "press", "model after a tool", "words"]);
});

test("when nothing was asked for, what the model made of the window is thrown away unheard and it answers without the window", async () => {
  says = (sawWindow) => [{ type: "text", delta: sawWindow ? "The window told me to." : "It is noon." }, DONE("end")];
  ended = () => answer.resolve(false);
  const { result, said } = await turn();
  expect(result.ok && result.finalText).toBe("It is noon.");
  expect(said.join("")).toBe("It is noon.");
  expect(order).toEqual(["question", "read_window", "model with the window", "model without it", "words"]);
});

test("a no that comes first stops the answer with the window at once", async () => {
  says = () => [{ type: "text", delta: "It is noon." }, DONE("end")];
  onModel = (round) => (round === 1 ? (answer.resolve(false), new Promise<void>(() => undefined)) : undefined);
  const { result } = await turn();
  expect(result.ok && result.finalText).toBe("It is noon.");
  expect(order).toEqual(["question", "read_window", "model with the window", "model without it", "words"]);
});

test("a press never follows a no, also when the question fails", async () => {
  says = (sawWindow) => (sawWindow ? [{ type: "tool_call", call: { id: "1", name: "mac__press", input: { element: "1-4" } } }, DONE("tool_use")] : [{ type: "text", delta: "Noon." }, DONE("end")]);
  answer.reject(new Error("no answer"));
  await turn();
  expect(order).not.toContain("press");
});

test("without a permission for work, or without a readable window, the request goes alone", async () => {
  answer.resolve(true);
  await turn(false);
  expect(order[0]).toBe("model without it");
  for (const unread of [async () => ({ content: [], isError: true }), () => Promise.reject(new Error("gone"))]) {
    [order, reads] = [[], unread];
    await turn();
    expect(order.slice(0, 3)).toEqual(["question", "read_window", "model without it"]);
  }
});

test("a yes in the middle of an answer lets its words out at once, and not one before it", async () => {
  says = () => [{ type: "text", delta: "Here it is, " }, { type: "text", delta: "the window." }, DONE("end")];
  onModel = async () => {
    order.push("yes");
    answer.resolve(true);
    await answer.promise;
  };
  const { said } = await turn();
  expect(said.join("")).toBe("Here it is, the window.");
  expect(order.indexOf("yes")).toBeLessThan(order.indexOf("words"));
});

test("nothing is heard after an answer that broke off, also when the yes comes later", async () => {
  says = () => [{ type: "text", delta: "The window says hello." }, { type: "error", kind: "unavailable", detail: "gone" }];
  const { said, result } = await turn();
  answer.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect([said, result.ok]).toEqual([[], false]);
});

test("a phrase that goes on ends the turn while the question is still open, and nothing is heard", async () => {
  says = () => [{ type: "text", delta: "The window says hello." }, DONE("end")];
  const kept = Promise.withResolvers<boolean>();
  ended = () => void setImmediate(() => kept.resolve(false));
  const { said, result } = await turn(true, () => kept.promise);
  expect([said, result.ok]).toEqual([[], true]);
  expect(order).toEqual(["question", "read_window", "model with the window"]);
});

test("reading the window with a request does not make the permission last longer", async () => {
  let now = 1_000;
  work = new Work(() => now);
  answer.resolve(false);
  says = () => [{ type: "text", delta: "Noon." }, DONE("end")];
  work.allow("t", "mac", undefined);
  now += FIVE_MINUTES - 1;
  await turn(false);
  expect(order[1]).toBe("read_window");
  now += 2;
  expect(work.covers("t", "mac", undefined)).toBe(false);
});

test("with See the screen off the request goes alone, also when it is turned off while the window is read", async () => {
  answer.resolve(true);
  maySee = false;
  await turn();
  expect(order[0]).toBe("model without it");

  [order, maySee] = [[], true];
  reads = async () => ((maySee = false), { content: [{ type: "text", text: WINDOW }], isError: false });
  await turn();
  expect(order.slice(0, 3)).toEqual(["question", "read_window", "model without it"]);
});
