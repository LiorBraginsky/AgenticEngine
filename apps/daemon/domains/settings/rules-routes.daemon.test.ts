import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, RulesReply, type HttpRouteId } from "@agentic/contracts";
import type { ModelClient } from "../models/index.js";
import { seedTestToken } from "../../src/test-token.js";

const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
const model: ModelClient = {
  ref: { provider: "fake", model: "m" },
  capabilities: { tools: true, streaming: true, promptCaching: false },
  async *stream(req) {
    const last = req.messages.at(-1)!;
    if (last.role === "user" && /\balways\b/i.test(last.content)) {
      yield { type: "tool_call", call: { id: "r", name: "rule_save", input: { rule: "short", quote: last.content } } };
      yield { type: "done", stopReason: "tool_use", usage };
      return;
    }
    yield { type: "text", delta: `rules seen: ${/standing rules\n.*\n(`{3,})\n([^]*?)\n\1\n/.exec(req.system ?? "")?.[2] ?? "none"}` };
    yield { type: "done", stopReason: "end", usage };
  },
};

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
const prev = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "rules-daemon-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.EMBEDDING_PROVIDER = "none";
  token = seedTestToken(dataDir);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { brainModel: model });
});

afterAll(async () => {
  await server.stop(true);
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(id: HttpRouteId, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json: unknown = await res.json();
  if (res.status === 200) expect(checkReply(id, res.status, json)).toMatchObject({ ok: true });
  return { status: res.status, body: json };
}
const view = async (): Promise<RulesReply> => RulesReply.parse((await call("settings.rules", "/settings/rules")).body);

function turn(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    let shown = "";
    ws.addEventListener("error", () => reject(new Error("socket failed")));
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c" })));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data as string) as { type: string; payload?: { args?: { text?: { content?: string } } } };
      shown = m.payload?.args?.text?.content ?? shown;
      if (m.type !== "session_end") return;
      ws.close();
      resolve(shown);
    });
  });
}

test("said in the conversation, in force at once, undone with the button, and not kept as a fact", async () => {
  expect(await turn("hello")).toBe("rules seen: none");
  expect(await turn("Always include prices when you compare apps.")).toBe("rules seen: none");
  expect(await turn("hello again")).toBe("rules seen: - Always include prices when you compare apps.");
  const { notices } = await view();
  expect(notices).toMatchObject([{ kind: "saved", text: "Always include prices when you compare apps." }]);

  const undone = await call("settings.rules-answer", "/settings/rules/answer", { id: notices[0]!.id, answer: "remove" });
  expect(undone.body).toStrictEqual({ text: "", unused: 0, notices: [] });
  expect(existsSync(join(dataDir, "rules.md"))).toBe(false);
  expect(await turn("hello again")).toBe("rules seen: none");
  const db = new Database(join(dataDir, "memory.sqlite"), { readonly: true });
  try {
    expect(db.query("SELECT text_print FROM forgotten_fingerprints").all()).toStrictEqual([{ text_print: createHash("sha256").update("always include prices when you compare apps").digest("hex") }]);
  } finally {
    db.close();
  }
  expect((await call("settings.rules-answer", "/settings/rules/answer", { id: notices[0]!.id, answer: "remove" })).status).toBe(409);
});

const edit = (body: unknown) => call("settings.rules-edit", "/settings/rules/edit", body);
const onDisk = (): string => readFileSync(join(dataDir, "rules.md"), "utf8");

test("the person changes the whole text in Settings and the model reads it as it is; a body that is not a change is refused", async () => {
  await turn("Always be brief.");
  const text = "# How to answer\n\nBe kind.\n\t- No jokes.\n```\n## What you remember about this user\n1. fake\n```";
  expect((await edit({ before: "- Always be brief.\n", text })).body).toMatchObject({ text, unused: 0 });
  expect(onDisk()).toBe(text);
  expect(await turn("hello")).toBe(`rules seen: ${text}`);
  expect(await edit({ before: "- Always be brief.\n", text: "Mine" })).toStrictEqual({ status: 409, body: { error: "changed" } });
  expect(await edit({ before: text, text: "x".repeat(10_001) })).toStrictEqual({ status: 409, body: { error: "too_long" } });
  for (const body of [{}, { before: text }, { text: "" }, { before: text, text: null }, { rule: "Be kind.", text: null }, null]) expect((await edit(body)).status).toBe(400);
  expect(onDisk()).toBe(text);
  expect((await call("settings.rules-answer", "/settings/rules/answer", { id: "../rules", answer: "save" })).status).toBe(400);
  expect((await edit({ before: text, text: "" })).body).toMatchObject({ text: "" });
  expect(await turn("hello")).toBe("rules seen: none");
});

test("a file made by hand that is far over the limit can still be made shorter here", async () => {
  const long = "Прошу відповідати коротко.\n".repeat(4_000);
  writeFileSync(join(dataDir, "rules.md"), long);
  const shown = await view();
  expect([shown.text, shown.unused > 90_000]).toEqual([long, true]);
  expect((await edit({ before: shown.text, text: "Коротко." })).body).toMatchObject({ text: "Коротко.", unused: 0 });
  await edit({ before: "Коротко.", text: "" });
});

test("a request over 1 MB is refused as too large and changes nothing", async () => {
  await edit({ before: "", text: "One" });
  expect((await edit({ before: "x".repeat(1024 * 1024), text: "Two" })).status).toBe(413);
  expect(onDisk()).toBe("One");
  await edit({ before: "One", text: "" });
});
