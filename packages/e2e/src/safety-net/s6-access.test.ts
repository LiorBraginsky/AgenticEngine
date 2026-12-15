/**
 * Safety net S6. Every HTTP route and WebSocket path the daemon has today, read from its code
 * (packages/daemon/src/index.ts and the route files it dispatches to: connectors/http-routes.ts,
 * memory/http-routes.ts, rituals/http-routes.ts, settings/http-routes.ts, proactivity/http.ts),
 * each asked four ways: no token, a wrong token, the right token from a foreign site (Origin),
 * the right token from the overlay's Origin. The daemon runs with every switchable feature on
 * (external agents, voice), so every path that can exist exists.
 *
 * Refused means: an HTTP answer 401 or 403; for a WebSocket, no upgrade. The table (HTTP status
 * codes; WebSocket "101" or the refusal's status) is recorded in
 * snapshots-temp/s6-access-matrix.json (the access matrix stage 3 must reproduce). Bodies are
 * harmless (unknown ids, invalid values): what a row records is whether the gates let it through.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ALLOWED_ORIGIN, expectSnapshot, FOREIGN_ORIGIN, Installation, localModelSettings, type Daemon } from "./harness.js";
import { ScriptedModel } from "./scripted-model.js";

const ID = "00000000-0000-4000-8000-000000000000";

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
  ["GET", "/history.html", "/history.html"],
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

type Case = "noToken" | "wrongToken" | "foreignOrigin" | "allowedOrigin";
const CASES: Record<Case, { token: "none" | "wrong" | "right"; origin: string }> = {
  noToken: { token: "none", origin: ALLOWED_ORIGIN },
  wrongToken: { token: "wrong", origin: ALLOWED_ORIGIN },
  foreignOrigin: { token: "right", origin: FOREIGN_ORIGIN },
  allowedOrigin: { token: "right", origin: ALLOWED_ORIGIN },
};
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

const refusedHttp = (s: number | string): boolean => s === 401 || s === 403;
const THROUGH = "through the gates";
const refusedWs = (s: number | string): boolean => s !== "101";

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
    // macOS only), so the allowed column records only whether the gates let the request through.
    if (!refusedHttp(row.allowedOrigin)) row.allowedOrigin = THROUGH;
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

/** Rows where a request without the token or from a foreign site was not refused. */
function contradicting(): string[] {
  const bad = (rows: Row[], refused: (s: number | string) => boolean) =>
    rows.filter((r) => !refused(r.noToken) || !refused(r.wrongToken) || !refused(r.foreignOrigin)).map((r) => `${r.route} ${JSON.stringify({ noToken: r.noToken, wrongToken: r.wrongToken, foreignOrigin: r.foreignOrigin })}`);
  return [...bad(matrix.http, refusedHttp), ...bad(matrix.ws, refusedWs)];
}

test("S6 access matrix: every route and path, four ways (snapshot)", () => {
  expect(matrix.http).toHaveLength(HTTP_ROUTES.length);
  expect(matrix.ws).toHaveLength(WS_PATHS.length);
  expectSnapshot("s6-access-matrix", matrix);
});

test.failing("S6 A request to the daemon without the token or from a foreign site is refused.", () => {
  // Expected failure today: some routes answer without the token or to a foreign Origin (see the rows listed by this assertion).
  expect(contradicting()).toEqual([]);
});
