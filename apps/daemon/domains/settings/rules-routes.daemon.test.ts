import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
    yield { type: "text", delta: `rules seen: ${/standing rules\n.*\n- (.+)$/m.exec(req.system ?? "")?.[1] ?? "none"}` };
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
  expect(await turn("hello again")).toBe("rules seen: Always include prices when you compare apps.");
  const { notices } = await view();
  expect(notices).toMatchObject([{ kind: "saved", text: "Always include prices when you compare apps." }]);

  const undone = await call("settings.rules-answer", "/settings/rules/answer", { id: notices[0]!.id, answer: "remove" });
  expect(undone.body).toStrictEqual({ rules: [], unused: 0, notices: [] });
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

test("the person can change and remove a rule in Settings; a body that is not a rule is refused", async () => {
  await turn("Always be brief.");
  const edited = await call("settings.rules-edit", "/settings/rules/edit", { rule: "Always be brief.", text: "Always be kind." });
  expect(edited.body).toMatchObject({ rules: ["Always be kind."] });
  expect(readFileSync(join(dataDir, "rules.md"), "utf8")).toBe("- Always be kind.\n");
  expect(await call("settings.rules-edit", "/settings/rules/edit", { rule: "Always be brief.", text: null })).toStrictEqual({ status: 409, body: { error: "gone" } });
  for (const body of [{}, { rule: "", text: null }, { rule: "Always be kind." }, { rule: "Always be kind.", text: 7 }, null]) {
    expect((await call("settings.rules-edit", "/settings/rules/edit", body)).status).toBe(400);
  }
  expect((await call("settings.rules-answer", "/settings/rules/answer", { id: "../rules", answer: "save" })).status).toBe(400);
  expect((await call("settings.rules-edit", "/settings/rules/edit", { rule: "Always be kind.", text: null })).body).toMatchObject({ rules: [] });
});
