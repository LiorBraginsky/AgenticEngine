import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HTTP_ROUTES, SURFACES, type HttpMethod, type Refusal, type Route, type RouteId, type RouteIdOf } from "@agentic/contracts";
import { ALLOWED_ORIGIN, FOREIGN_ORIGIN, Installation, localModelSettings, type Daemon } from "../safety-net/harness.js";
import { hasToolResult, lastUserText, ScriptedModel, type ModelReply, type SeenRequest } from "../safety-net/scripted-model.js";

type HttpRouteId = Exclude<RouteId, RouteIdOf<"socket">>;

interface Made {
  ritualId: string;
  commitmentId: string;
  taskId: string;
}

interface Sample {
  path: string | ((m: Made) => string);
  body?: unknown;
}

const SEEDED = "seeded";
const DOOMED = "doomed";
const someId = (): string => crypto.randomUUID();

const SAMPLES: Record<HttpRouteId, Sample> = {
  "connectors.oauth-callback": { path: "/connectors/oauth/callback?state=unknown&code=unknown" },
  "connectors.list": { path: "/connectors" },
  "connectors.add": { path: "/connectors", body: {} },
  "connectors.import": { path: "/connectors/import/claude-desktop", body: {} },
  "connectors.apps-call": { path: "/connectors/apps/call", body: {} },
  "connectors.open-link": { path: "/connectors/open-link", body: { url: "not a link" } },
  "connectors.catalog": { path: "/connectors/catalog" },
  "connectors.catalog-add": { path: "/connectors/catalog/notion/add", body: { unknown: 1 } },
  "connectors.oauth-start": { path: `/connectors/${SEEDED}/oauth/start`, body: {} },
  "connectors.check": { path: `/connectors/${SEEDED}/check`, body: {} },
  "connectors.update": { path: `/connectors/${SEEDED}`, body: { enabled: "not a boolean" } },
  "connectors.remove": { path: `/connectors/${DOOMED}` },
  "memory.threads": { path: "/memory/threads" },
  "memory.thread": { path: () => `/memory/thread/${someId()}` },
  "memory.forget": { path: "/memory/forget", body: { target_type: "fact", fact_id: someId() } },
  "memory.edit": { path: "/memory/edit", body: { target_type: "fact", fact_id: someId(), replacement: "x" } },
  "memory.conversation": { path: "/memory/conversation?limit=5" },
  "memory.facts": { path: "/memory/facts" },
  "memory.now": { path: "/memory/now" },
  "memory.now-remove": { path: "/memory/now/remove", body: { line_id: someId(), text: "gone" } },
  "rituals.view": { path: "/rituals" },
  "rituals.create": { path: "/rituals", body: {} },
  "rituals.run-start": { path: () => `/rituals/runs/${someId()}/start`, body: { threadId: 1 } },
  "rituals.run-skip": { path: () => `/rituals/runs/${someId()}/skip`, body: {} },
  "rituals.delete": { path: (m) => `/rituals/${m.ritualId}/delete`, body: {} },
  "rituals.update": { path: () => `/rituals/${someId()}`, body: { name: 1 } },
  "commitments.delete": { path: (m) => `/commitments/${m.commitmentId}/delete`, body: {} },
  "commitments.update": { path: () => `/commitments/${someId()}`, body: { status: "no-such-status" } },
  "settings.view": { path: "/settings" },
  "settings.save": { path: "/settings", body: { version: 999 } },
  "settings.key": { path: "/settings/key", body: { provider: "no-such-provider", value: "x" } },
  "settings.key-remove": { path: "/settings/key/remove", body: { provider: "no-such-provider" } },
  "settings.voice-models": { path: "/settings/voice-models" },
  "settings.voice-models-download": { path: "/settings/voice-models/download", body: { model: "no-such-model" } },
  "settings.voice-models-stop": { path: "/settings/voice-models/stop", body: { model: "no-such-model" } },
  "settings.voice-models-remove": { path: "/settings/voice-models/remove", body: { model: "no-such-model" } },
  "settings.voice-services": { path: "/settings/voice-services" },
  "settings.voice-services-voices": { path: "/settings/voice-services/voices?service=no-such-service" },
  "settings.voice-sample": { path: "/settings/voice-sample?model=kokoro-en" },
  "settings.local-models": { path: "/settings/local-models?endpoint=no-such-endpoint" },
  "settings.remote-models": { path: "/settings/remote-models?endpoint=no-such-endpoint" },
  "settings.engine-models": { path: "/settings/engine-models" },
  "settings.engine-models-download": { path: "/settings/engine-models/download", body: { model: "no-such-model" } },
  "settings.engine-models-remove": { path: "/settings/engine-models/remove", body: { model: "no-such-model" } },
  "settings.engine-models-add": { path: "/settings/engine-models/add", body: { repo: "nobody/none" } },
  "settings.model-catalog": { path: "/settings/model-catalog?q=x" },
  "settings.usage": { path: "/settings/usage?from=0" },
  "settings.turns": { path: "/settings/turns" },
  "settings.rules": { path: "/settings/rules" },
  "settings.rules-answer": { path: "/settings/rules/answer", body: { id: crypto.randomUUID(), answer: "remove" } },
  "settings.rules-edit": { path: "/settings/rules/edit", body: { before: "x", text: "" } },
  "settings.open": { path: "/settings/open", body: {} },
  "proactive.list": { path: "/proactive" },
  "proactive.status": { path: "/proactive/status" },
  "proactive.item": { path: () => `/proactive/items/${someId()}`, body: {} },
  "proactive.unmute": { path: "/proactive/unmute", body: {} },
  "proactive.restore": { path: "/proactive/restore", body: {} },
  "proactive.offer": { path: "/proactive/offer", body: {} },
  "tasks.list": { path: "/tasks" },
  "tasks.mode": { path: "/tasks/mode", body: {} },
  "tasks.folders": { path: "/tasks/folders" },
  "tasks.folders-remove": { path: "/tasks/folders/remove", body: {} },
  "tasks.view": { path: (m) => `/tasks/${m.taskId}` },
  "tasks.answer": { path: (m) => `/tasks/${m.taskId}/answer`, body: {} },
  "tasks.stop": { path: (m) => `/tasks/${m.taskId}/stop`, body: {} },
  "tasks.continue": { path: (m) => `/tasks/${m.taskId}/continue`, body: {} },
  "tasks.thinking": { path: (m) => `/tasks/${m.taskId}/thinking`, body: { thinking: "careful" } },
  "tasks.message": { path: (m) => `/tasks/${m.taskId}/message`, body: {} },
  "tasks.open-file": { path: (m) => `/tasks/${m.taskId}/open-file`, body: {} },
};

const NOT_PROVABLE: Partial<Record<HttpRouteId, string>> = {
  "rituals.run-skip": "skip looks the run up first; runs are made only by the scheduler, at a ritual's time on the real clock",
  ...(process.platform === "darwin"
    ? {}
    : {
        "settings.key": "the key setter exists on macOS only; elsewhere the route and its other methods both answer 404 first",
        "settings.key-remove": "keys are deleted on macOS only; elsewhere the route and its other methods both answer 404 first",
      }),
};

const UNKNOWN_PATH: Partial<Record<Route["surface"], string>> = {
  connectors: "/connectors/no/such/path",
  memory: "/memory/no-such-path",
  rituals: "/rituals/no/such/path",
  proactive: "/proactive/no-such-path",
  tasks: "/tasks/no-such-path",
};

const METHODS: HttpMethod[] = ["PUT", "DELETE", "PATCH", "GET", "POST"];

function otherMethod(route: Route): HttpMethod {
  const taken = HTTP_ROUTES.filter((r) => r.surface === route.surface && r.path === route.path).map((r) => r.method as HttpMethod);
  return METHODS.find((m) => !taken.includes(m))!;
}

interface Answer {
  status: number;
  body: string;
}
const text = (a: Answer): string => `${a.status} ${a.body}`;
const refusalText = (r: Refusal): string => `${r.status} ${"text" in r ? r.text : JSON.stringify(r.json)}`;

async function call(d: Daemon, method: string, path: string, o: { token?: string | null; origin?: string | null; body?: unknown } = {}): Promise<Answer> {
  const res = await d.request(method, path, { token: o.token, origin: o.origin, ...(o.body !== undefined ? { json: o.body } : {}) });
  return { status: res.status, body: await res.text() };
}

async function refusedUpgrade(d: Daemon, path: string, token: string | null, origin: string | null): Promise<Answer> {
  const res = await fetch(d.url(path), {
    headers: {
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
      "Sec-WebSocket-Version": "13",
      ...(token !== null ? { "Sec-WebSocket-Protocol": token } : {}),
      ...(origin !== null ? { Origin: origin } : {}),
    },
  });
  return { status: res.status, body: await res.text() };
}

const COMMITMENT_ASK = "Routes: I promise to water the plants.";
const TASK_ASK = "Routes: compare two apps in the background.";

function brain(req: SeenRequest): ModelReply {
  const save = req.tools.find((t) => t.name === "commitments_save");
  if (req.stream && save && lastUserText(req) === COMMITMENT_ASK && !hasToolResult(req)) {
    return { toolCalls: [{ name: save.name, arguments: { items: [{ text: "water the plants" }] } }] };
  }
  if (req.tools.some((t) => t.name === "task_start") && lastUserText(req) === TASK_ASK && !hasToolResult(req)) {
    return { toolCalls: [{ name: "task_start", arguments: { title: "Compare", brief: "Compare two apps." } }] };
  }
  return { text: "ok" };
}

const disabledConnector = (id: string) => ({
  id,
  name: id,
  enabled: false,
  source: "manual",
  transport: { type: "stdio", command: "/no/such/program", args: [], env: {} },
  tools: {},
});

let model: ScriptedModel | undefined;
let inst: Installation | undefined;
let d: Daemon;
let made: Made;

beforeAll(async () => {
  model = new ScriptedModel(brain);
  inst = new Installation({
    settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }),
    connectors: { version: 1, connectors: [disabledConnector(SEEDED), disabledConnector(DOOMED)] },
    env: { AGENTIC_EXTERNAL_AGENTS: "1" },
  });
  d = await inst.start();
  const main = await d.openMain();
  try {
    const threadId = crypto.randomUUID();
    await main.turn(COMMITMENT_ASK, { threadId });
    await main.turn(TASK_ASK, { threadId });
  } finally {
    await main.close();
  }
  const view = await d.api<{ commitments: Array<{ id: string }> }>("GET", "/rituals");
  const { body: list } = await d.api<{ tasks: Array<{ id: string }> }>("GET", "/tasks");
  if (list.tasks.length !== 1) throw new Error("could not start the task");
  const ritual = await d.api<{ ritual: { id: string } }>("POST", "/rituals", { name: "Routes", times: ["03:00"], enabled: false });
  if (view.status !== 200 || view.body.commitments.length !== 1 || ritual.status !== 200) throw new Error("could not make the ritual and the commitment");
  made = { ritualId: ritual.body.ritual.id, commitmentId: view.body.commitments[0]!.id, taskId: list.tasks[0]!.id };
}, 60_000);

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

describe("every HTTP route of the table, on the real daemon", () => {
  for (const route of HTTP_ROUTES) {
    if (route.auth !== "token" && route.auth !== "oauth-state") continue;
    const sample = SAMPLES[route.id];
    test(`${route.id}: ${route.method} ${route.path} (${route.auth})`, async () => {
      const path = typeof sample.path === "function" ? sample.path(made) : sample.path;
      const policy = SURFACES[route.surface];
      const body = sample.body;
      const noToken = await call(d, route.method, path, { token: null, body });
      const foreign = await call(d, route.method, path, { origin: FOREIGN_ORIGIN, body });
      const unknown = UNKNOWN_PATH[route.surface];
      const fallbacks = new Set([
        ...(unknown !== undefined ? [text(await call(d, route.method, unknown, { body }))] : []),
        text(await call(d, otherMethod(route), path, { body })),
      ]);
      const good = await call(d, route.method, path, { body });

      expect([401, 403, 405]).not.toContain(good.status);
      expect(fallbacks.has(text(good))).toBe(route.id in NOT_PROVABLE);
      if (route.auth === "token") {
        expect(text(noToken)).toBe(refusalText(policy.refusals.token));
        expect(text(foreign)).toBe(refusalText(policy.refusals.origin));
      } else {
        expect(noToken.status).toBe(good.status);
        expect(foreign.status).toBe(good.status);
      }
    });
  }
});

describe("every socket path of the table, on the real daemon", () => {
  for (const route of HTTP_ROUTES) {
    if (route.auth !== "socket" && route.auth !== "socket-local") continue;
    test(`${route.id}: ${route.path} (${route.auth})`, async () => {
      const policy = SURFACES.socket;
      const goodOrigin = route.auth === "socket" ? ALLOWED_ORIGIN : null;
      const badOrigin = route.auth === "socket" ? null : ALLOWED_ORIGIN;
      expect(await d.upgrade(route.path, d.token, goodOrigin)).toBe("101");
      expect(text(await refusedUpgrade(d, route.path, null, goodOrigin))).toBe(refusalText(policy.refusals.token));
      expect(text(await refusedUpgrade(d, route.path, d.token, badOrigin))).toBe(refusalText(policy.refusals.origin));
    });
  }
});

const padded = (bytes: number): { pad: string } => ({ pad: "x".repeat(bytes - 10) });
const MiB = 1024 * 1024;

describe("a POST reads its body under the surface's limit: over it 413 with the token and 401 without", () => {
  const cases = [
    { surface: "proactive", path: "/proactive/no-such-path", under: 3 * 1024, over: 6 * 1024, underAnswer: 404 },
    { surface: "rituals", path: "/rituals/no/such/path", under: 15 * 1024, over: 20 * 1024, underAnswer: 404 },
    { surface: "connectors", path: "/connectors", under: MiB, over: MiB + 1, underAnswer: 400 },
    { surface: "memory", path: "/memory/forget", under: 63 * 1024, over: 64 * 1024 + 1, underAnswer: 400 },
    { surface: "memory", path: "/memory/edit", under: 63 * 1024, over: 64 * 1024 + 1, underAnswer: 400 },
  ] as const;
  for (const c of cases) {
    test(`${c.surface}: POST ${c.path} of ${c.over} bytes is 413 with the token and 401 without; ${c.under} bytes is ${c.underAnswer}`, async () => {
      const over = await call(d, "POST", c.path, { body: padded(c.over) });
      expect(over.status).toBe(413);
      expect(text(await call(d, "POST", c.path, { token: null, body: padded(c.over) }))).toBe(refusalText(SURFACES[c.surface].refusals.token));
      expect((await call(d, "POST", c.path, { body: padded(c.under) })).status).toBe(c.underAnswer);
    });
  }
});

describe("a body sent in chunks, without its length, is counted in bytes", () => {
  const cases = [
    { path: "/connectors", limit: MiB },
    { path: "/memory/edit", limit: 64 * 1024 },
  ] as const;
  for (const c of cases) {
    test(`POST ${c.path}: fewer than ${c.limit} characters that make more than ${c.limit} bytes are 413`, async () => {
      const chunk = new TextEncoder().encode("ї".repeat(1024));
      let left = Math.ceil((c.limit * 0.6) / 1024);
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (left-- > 0) controller.enqueue(chunk);
          else controller.close();
        },
      });
      const res = await fetch(d.url(c.path), { method: "POST", headers: { Authorization: `Bearer ${d.token}` }, body });
      expect(text({ status: res.status, body: await res.text() })).toBe('413 {"error":"too_large"}');
    });
  }
});

describe("a method no rituals route takes", () => {
  test("DELETE /rituals with the token is 405", async () => {
    expect(text(await call(d, "DELETE", "/rituals"))).toBe('405 {"error":"method_not_allowed"}');
  });
});
