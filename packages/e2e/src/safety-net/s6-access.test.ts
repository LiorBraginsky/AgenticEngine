/**
 * Safety net S6. Every HTTP route and WebSocket path the daemon has today, read from its code
 * (apps/daemon/src/index.ts and the route files it dispatches to: connectors/http-routes.ts,
 * memory/http-routes.ts, rituals/http-routes.ts, settings/http-routes.ts, proactivity/http.ts),
 * each asked five ways: no token, a wrong token, the right token from a foreign site (Origin),
 * the right token from the overlay's Origin, the right token with no Origin (a local program, as
 * Claude Code's bridge client is). The daemon runs with every switchable feature on (external
 * agents, voice), so every path that can exist exists.
 *
 * Refused means: an HTTP answer 401 or 403; for a WebSocket, no upgrade. The OAuth callback is
 * the one route without a token by design (a browser redirect cannot carry one): its gate is the
 * sign-in flow's state, so it counts as refused when its answer is not 2xx (the state asked here
 * is unknown). The table (HTTP status codes; WebSocket "101" or the refusal's status) is stated
 * literally below. Bodies are harmless (unknown ids, invalid values): what a row records is whether
 * the gates let it through.
 * The sentence is about the first three columns; the last two are the positive cases.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ALLOWED_ORIGIN, FOREIGN_ORIGIN, Installation, localModelSettings, type Daemon } from "./harness.js";
import { ScriptedModel } from "./scripted-model.js";

const ID = "00000000-0000-4000-8000-000000000000";

/** The OAuth callback: tokenless by design, gated by the state of a sign-in the daemon started. */
const STATE_GATED = "GET /connectors/oauth/callback";

/** [method, path as written in the code, path requested, body]. */
const HTTP_ROUTES: [string, string, string, unknown?][] = [
  // connectors/http-routes.ts
  ["GET", "/connectors/oauth/callback", "/connectors/oauth/callback?state=unknown&code=unknown"],
  ["GET", "/connectors", "/connectors"],
  ["POST", "/connectors", "/connectors", {}],
  ["POST", "/connectors/import/claude-desktop", "/connectors/import/claude-desktop", { confirm: false }],
  ["POST", "/connectors/apps/call", "/connectors/apps/call", { connector_id: "engine", tool_name: "deny", arguments: { approval_id: ID } }],
  ["POST", "/connectors/open-link", "/connectors/open-link", { url: "not a link" }],
  ["GET", "/connectors/catalog", "/connectors/catalog"],
  ["POST", "/connectors/catalog/:entry/add", "/connectors/catalog/no-such-entry/add", {}],
  ["POST", "/connectors/:id/oauth/start", "/connectors/no-such-id/oauth/start", {}],
  ["POST", "/connectors/:id/check", "/connectors/no-such-id/check", {}],
  ["PATCH", "/connectors/:id", "/connectors/no-such-id", {}],
  ["DELETE", "/connectors/:id", "/connectors/no-such-id"],
  // memory/http-routes.ts
  ["GET", "/memory/threads", "/memory/threads"],
  ["GET", "/memory/thread/:id", `/memory/thread/${ID}`],
  ["POST", "/memory/forget", "/memory/forget", { target_type: "fact", fact_id: ID }],
  ["POST", "/memory/edit", "/memory/edit", { target_type: "fact", fact_id: ID, replacement: "x" }],
  // rituals/http-routes.ts
  ["GET", "/rituals", "/rituals"],
  ["POST", "/rituals", "/rituals", {}],
  ["POST", "/rituals/runs/:id/start", `/rituals/runs/${ID}/start`, { threadId: ID }],
  ["POST", "/rituals/runs/:id/skip", `/rituals/runs/${ID}/skip`, {}],
  ["POST", "/rituals/:id/delete", `/rituals/${ID}/delete`, {}],
  ["POST", "/rituals/:id", `/rituals/${ID}`, {}],
  ["POST", "/commitments/:id/delete", `/commitments/${ID}/delete`, {}],
  ["POST", "/commitments/:id", `/commitments/${ID}`, {}],
  // settings/http-routes.ts
  ["GET", "/settings", "/settings"],
  ["PUT", "/settings", "/settings", { version: 999 }],
  ["POST", "/settings/key", "/settings/key", { provider: "no-such-provider", value: "x" }],
  ["GET", "/settings/voice-models", "/settings/voice-models"],
  ["POST", "/settings/voice-models/download", "/settings/voice-models/download", { model: "no-such-model" }],
  ["POST", "/settings/voice-models/remove", "/settings/voice-models/remove", { model: "no-such-model" }],
  ["GET", "/settings/local-models", "/settings/local-models?endpoint=no-such-endpoint"],
  ["GET", "/settings/turns", "/settings/turns"],
  // proactivity/http.ts
  ["GET", "/proactive", "/proactive"],
  ["GET", "/proactive/status", "/proactive/status"],
  ["POST", "/proactive/items/:id", `/proactive/items/${ID}`, { event: "opened" }],
  ["POST", "/proactive/unmute", "/proactive/unmute"],
  ["POST", "/proactive/restore", "/proactive/restore", { key: "no-such-key" }],
  ["POST", "/proactive/offer", "/proactive/offer", {}],
];

/** index.ts: "/" (and any path no route takes) is the main socket, "/voice" voice, "/bridge" Claude Code's channel. */
const WS_PATHS = ["/", "/voice", "/bridge"];

type Case = "noToken" | "wrongToken" | "foreignOrigin" | "allowedOrigin" | "noOrigin";
const CASES: Record<Case, { token: "none" | "wrong" | "right"; origin: string | null }> = {
  noToken: { token: "none", origin: ALLOWED_ORIGIN },
  wrongToken: { token: "wrong", origin: ALLOWED_ORIGIN },
  foreignOrigin: { token: "right", origin: FOREIGN_ORIGIN },
  allowedOrigin: { token: "right", origin: ALLOWED_ORIGIN },
  noOrigin: { token: "right", origin: null },
};
/** The cases the sentence is about: each must be refused. */
const MUST_REFUSE: Case[] = ["noToken", "wrongToken", "foreignOrigin"];
/** The cases that must get through somewhere: past the gates their answers may differ by platform. */
const POSITIVE: Case[] = ["allowedOrigin", "noOrigin"];
const WRONG_TOKEN = "0".repeat(64);

type Row = { route: string } & Record<Case, number | string>;

async function httpCase(d: Daemon, method: string, path: string, body: unknown, c: (typeof CASES)[Case]): Promise<number> {
  const token = c.token === "none" ? null : c.token === "wrong" ? WRONG_TOKEN : d.token;
  const res = await d.request(method, path, { token, origin: c.origin, ...(body !== undefined ? { json: body } : {}) });
  await res.arrayBuffer();
  return res.status;
}

async function wsCase(d: Daemon, path: string, c: (typeof CASES)[Case]): Promise<string> {
  const token = c.token === "none" ? null : c.token === "wrong" ? WRONG_TOKEN : d.token;
  return d.upgrade(path, token, c.origin);
}

type Refused = (s: number | string) => boolean;
const refusedByToken: Refused = (s) => s === 401 || s === 403;
const refusedByState: Refused = (s) => typeof s !== "number" || s < 200 || s > 299;
const refusedHttp = (route: string): Refused => (route === STATE_GATED ? refusedByState : refusedByToken);
const THROUGH = "through the gates";
const refusedWs: Refused = (s) => s !== "101";

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

let matrix: { http: Row[]; ws: Row[] };

beforeAll(async () => {
  model = new ScriptedModel(() => ({ text: "ok" }));
  inst = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }), env: { AGENTIC_EXTERNAL_AGENTS: "1" } });
  const d = await inst.start();
  const http: Row[] = [];
  for (const [method, route, path, body] of HTTP_ROUTES) {
    const row = { route: `${method} ${route}` } as Row;
    for (const k of Object.keys(CASES) as Case[]) row[k] = await httpCase(d, method, path, body, CASES[k]);
    // Past the gates, some answers differ by platform (key entry and voice downloads exist on
    // macOS only), so the positive columns record only whether the gates let the request through.
    for (const k of POSITIVE) if (!refusedHttp(row.route)(row[k])) row[k] = THROUGH;
    http.push(row);
  }
  const ws: Row[] = [];
  for (const path of WS_PATHS) {
    const row = { route: `WS ${path}` } as Row;
    for (const k of Object.keys(CASES) as Case[]) row[k] = await wsCase(d, path, CASES[k]);
    ws.push(row);
  }
  matrix = { http, ws };
}, 30_000);

/** Rows where a request without the token or from a foreign site was not refused, with the cases that got through. */
function contradicting(): string[] {
  const bad = (rows: Row[], refused: (route: string) => Refused) =>
    rows.flatMap((r) => {
      const through = MUST_REFUSE.filter((k) => !refused(r.route)(r[k]));
      return through.length === 0 ? [] : [`${r.route} (${through.map((k) => `${k}: ${r[k]}`).join(", ")})`];
    });
  return [...bad(matrix.http, refusedHttp), ...bad(matrix.ws, () => refusedWs)];
}

test("S6 access matrix: every route and path, five ways", () => {
  expect(matrix.http).toHaveLength(HTTP_ROUTES.length);
  expect(matrix.ws).toHaveLength(WS_PATHS.length);
  // Every HTTP route: no token and a wrong token 401, a foreign site 403, the right token through
  // with or without the overlay's Origin. The callback answers an unknown state 400 whoever asks.
  const gated = { noToken: 401, wrongToken: 401, foreignOrigin: 403, allowedOrigin: THROUGH, noOrigin: THROUGH };
  const callback = { noToken: 400, wrongToken: 400, foreignOrigin: 400, allowedOrigin: 400, noOrigin: 400 };
  expect(matrix.http).toEqual(
    HTTP_ROUTES.map(([method, route]) => ({ route: `${method} ${route}`, ...(`${method} ${route}` === STATE_GATED ? callback : gated) })),
  );
  // The main and voice sockets open with the overlay's Origin only; the bridge only without one.
  expect(matrix.ws).toEqual([
    { route: "WS /", noToken: "401", wrongToken: "401", foreignOrigin: "403", allowedOrigin: "101", noOrigin: "403" },
    { route: "WS /voice", noToken: "401", wrongToken: "401", foreignOrigin: "403", allowedOrigin: "101", noOrigin: "403" },
    { route: "WS /bridge", noToken: "401", wrongToken: "401", foreignOrigin: "403", allowedOrigin: "403", noOrigin: "101" },
  ]);
});

test("S6 control: the right token gets through every route and path in one of the positive cases", () => {
  // Not the callback: an unknown sign-in state is refused whoever asks.
  const shut = (rows: Row[], refused: (route: string) => Refused) =>
    rows.filter((r) => r.route !== STATE_GATED && POSITIVE.every((k) => refused(r.route)(r[k]))).map((r) => r.route);
  expect([...shut(matrix.http, refusedHttp), ...shut(matrix.ws, () => refusedWs)]).toEqual([]);
});

test("S6 A request to the daemon without the token or from a foreign site is refused.", () => {
  expect(contradicting()).toEqual([]);
});
