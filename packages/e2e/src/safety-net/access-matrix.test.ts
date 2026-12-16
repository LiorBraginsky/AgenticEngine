/**
 * The full access matrix of today's dispatch: a reference snapshot for the route table.
 *
 * Today each surface does its own gates: index.ts (Host guard for /connectors and /memory, the
 * WebSocket token and Origin gates, the fall-through for any other path), and the route files it
 * calls (connectors/http-routes.ts, memory/http-routes.ts, rituals/http-routes.ts,
 * settings/http-routes.ts, proactivity/http.ts). This scenario asks every route, plus per surface
 * an unknown path, a wrong method and a CORS preflight, plus plain HTTP to the socket paths and
 * WebSocket upgrades, in many combinations of token × Origin × Host, and records what comes back
 * in snapshots-temp/access-matrix-full.json. A router that replaces the dispatch must give the
 * same file.
 *
 * It judges nothing: whether an answer is right is not this test's question. The one control is
 * that the good case (right token, the overlay's Origin, the loopback Host) gets through on every
 * real route.
 *
 * Every request goes over a raw TCP socket (node:net), so the Host header is exactly the one
 * written here. A cell is the status, the body and the headers content-type, vary and every
 * access-control-*. An answer that got past the gates into a route's handler is recorded as
 * "through the gates" with only vary and access-control-* (the handler's own answer may differ by
 * platform: key entry and voice downloads exist on macOS only).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createConnection } from "node:net";
import { expectSnapshot, Installation, localModelSettings, type Daemon } from "./harness.js";
import { ScriptedModel } from "./scripted-model.js";

const ID = "00000000-0000-4000-8000-000000000000";
const WRONG_TOKEN = "0".repeat(64);
const THROUGH = "through the gates";
const UPGRADED = "101 upgraded";

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────

type Kind = "route" | "unknown path" | "wrong method" | "preflight" | "outside the surfaces" | "websocket";
interface Row {
  kind: Kind;
  method: string;
  /** The path as written in the code (the row's name). */
  route: string;
  /** The path requested. */
  path: string;
  body?: unknown;
}

const route = (method: string, r: string, path: string = r, body?: unknown): Row => ({ kind: "route", method, route: r, path, ...(body !== undefined ? { body } : {}) });
const other = (kind: Kind, method: string, path: string, body?: unknown): Row => ({ kind, method, route: path, path, ...(body !== undefined ? { body } : {}) });

/** Read from the code: every HTTP route each surface answers (method, path, harmless body). */
const ROUTES: Row[] = [
  // connectors/http-routes.ts
  route("GET", "/connectors/oauth/callback", "/connectors/oauth/callback?state=unknown&code=unknown"),
  route("GET", "/connectors"),
  route("POST", "/connectors", "/connectors", {}),
  route("POST", "/connectors/import/claude-desktop", "/connectors/import/claude-desktop", { confirm: false }),
  route("POST", "/connectors/apps/call", "/connectors/apps/call", { connector_id: "engine", tool_name: "deny", arguments: { approval_id: ID } }),
  route("POST", "/connectors/open-link", "/connectors/open-link", { url: "not a link" }),
  route("GET", "/connectors/catalog"),
  route("POST", "/connectors/catalog/:entry/add", "/connectors/catalog/no-such-entry/add", {}),
  route("POST", "/connectors/:id/oauth/start", "/connectors/no-such-id/oauth/start", {}),
  route("POST", "/connectors/:id/check", "/connectors/no-such-id/check", {}),
  route("PATCH", "/connectors/:id", "/connectors/no-such-id", {}),
  route("DELETE", "/connectors/:id", "/connectors/no-such-id"),
  // memory/http-routes.ts
  route("GET", "/memory/threads"),
  route("GET", "/memory/thread/:id", `/memory/thread/${ID}`),
  route("POST", "/memory/forget", "/memory/forget", { target_type: "fact", fact_id: ID }),
  route("POST", "/memory/edit", "/memory/edit", { target_type: "fact", fact_id: ID, replacement: "x" }),
  // rituals/http-routes.ts
  route("GET", "/rituals"),
  route("POST", "/rituals", "/rituals", {}),
  route("POST", "/rituals/runs/:id/start", `/rituals/runs/${ID}/start`, { threadId: ID }),
  route("POST", "/rituals/runs/:id/skip", `/rituals/runs/${ID}/skip`, {}),
  route("POST", "/rituals/:id/delete", `/rituals/${ID}/delete`, {}),
  route("POST", "/rituals/:id", `/rituals/${ID}`, {}),
  route("POST", "/commitments/:id/delete", `/commitments/${ID}/delete`, {}),
  route("POST", "/commitments/:id", `/commitments/${ID}`, {}),
  // settings/http-routes.ts
  route("GET", "/settings"),
  route("PUT", "/settings", "/settings", { version: 999 }),
  route("POST", "/settings/key", "/settings/key", { provider: "no-such-provider", value: "x" }),
  route("GET", "/settings/voice-models"),
  route("POST", "/settings/voice-models/download", "/settings/voice-models/download", { model: "no-such-model" }),
  route("POST", "/settings/voice-models/remove", "/settings/voice-models/remove", { model: "no-such-model" }),
  route("GET", "/settings/local-models", "/settings/local-models?endpoint=no-such-endpoint"),
  route("GET", "/settings/turns"),
  // proactivity/http.ts
  route("GET", "/proactive"),
  route("GET", "/proactive/status"),
  route("POST", "/proactive/items/:id", `/proactive/items/${ID}`, { event: "opened" }),
  route("POST", "/proactive/unmute", "/proactive/unmute", {}),
  route("POST", "/proactive/restore", "/proactive/restore", { key: "no-such-key" }),
  route("POST", "/proactive/offer", "/proactive/offer", {}),
];

/** Per surface: an unknown path under its prefix, a known path with a wrong method, a preflight. */
const SURFACE_ROWS: Row[] = [
  other("unknown path", "GET", "/connectors/no/such/path"),
  other("wrong method", "PUT", "/connectors"),
  other("wrong method", "POST", "/connectors/oauth/callback"),
  other("preflight", "OPTIONS", "/connectors"),
  other("unknown path", "GET", "/memory/no-such-path"),
  other("wrong method", "DELETE", "/memory/threads"),
  other("preflight", "OPTIONS", "/memory/threads"),
  other("unknown path", "GET", "/rituals/no/such/path"),
  other("unknown path", "POST", "/commitments/no/such/path", {}),
  other("wrong method", "DELETE", "/rituals"),
  other("preflight", "OPTIONS", "/rituals"),
  other("unknown path", "GET", "/settings/no-such-path"),
  other("wrong method", "DELETE", "/settings"),
  other("preflight", "OPTIONS", "/settings"),
  other("unknown path", "GET", "/proactive/no-such-path"),
  other("unknown path", "POST", "/proactive/no-such-path", {}),
  other("wrong method", "DELETE", "/proactive/status"),
  other("preflight", "OPTIONS", "/proactive"),
];

/** Plain HTTP (no upgrade) to paths no HTTP surface takes, including bare prefixes of two surfaces. */
const OUTSIDE_ROWS: Row[] = [
  other("outside the surfaces", "GET", "/"),
  other("outside the surfaces", "GET", "/no-such-surface"),
  other("outside the surfaces", "GET", "/memory"),
  other("outside the surfaces", "GET", "/commitments"),
];

const HTTP_ROWS: Row[] = [...ROUTES, ...SURFACE_ROWS, ...OUTSIDE_ROWS];
const WS_ROWS: Row[] = ["/", "/voice", "/bridge", "/no-such-path"].map((p) => other("websocket", "GET", p));

// ── Cases (columns) ───────────────────────────────────────────────────────────────────────────

/** How the token is sent. HTTP surfaces read `Authorization: Bearer`, the socket gate the subprotocol. */
type Token =
  | "none"
  | "wrong"
  | "right"
  | "bare" // HTTP: the right token as the whole Authorization value, no scheme
  | "lowercase scheme" // HTTP: "bearer <token>"
  | "double space" // HTTP: "Bearer  <token>"
  | "in subprotocol" // HTTP: no Authorization; the right token as Sec-WebSocket-Protocol
  | "in authorization" // WS: no subprotocol; "Authorization: Bearer <token>"
  | "bearer subprotocol" // WS: subprotocol "Bearer <token>"
  | "subprotocol list"; // WS: subprotocol "<token>, other"

type HostKind = "127.0.0.1:<port>" | "localhost:<port>" | "evil.example:<port>" | "127.0.0.1:<other port>" | "localhost:<other port>";

interface Case {
  token: Token;
  origin: string | null;
  host: HostKind;
}

const GOOD_ORIGIN = "tauri://localhost";
const FOREIGN = "https://evil.example";
const GOOD_HOST: HostKind = "127.0.0.1:<port>";
const c = (token: Token, origin: string | null = GOOD_ORIGIN, host: HostKind = GOOD_HOST): Case => ({ token, origin, host });

/** Columns every row gets: the good case, every single-factor deviation of Origin and Host, and the order-revealing combinations. */
const SHARED_CASES: Record<string, Case> = {
  good: c("right"),
  // token
  "token: none": c("none"),
  "token: wrong": c("wrong"),
  // Origin
  "origin: none": c("right", null),
  "origin: http://tauri.localhost": c("right", "http://tauri.localhost"),
  "origin: http://localhost:1420": c("right", "http://localhost:1420"),
  "origin: foreign": c("right", FOREIGN),
  "origin: tauri://localhost.evil.example": c("right", "tauri://localhost.evil.example"),
  "origin: http://localhost:14200": c("right", "http://localhost:14200"),
  "origin: http://tauri.localhost:80": c("right", "http://tauri.localhost:80"),
  "origin: null (the string)": c("right", "null"),
  "origin: tauri://localhost/": c("right", "tauri://localhost/"),
  "origin: TAURI://LOCALHOST": c("right", "TAURI://LOCALHOST"),
  // Host
  "host: localhost:<port>": c("right", GOOD_ORIGIN, "localhost:<port>"),
  "host: foreign": c("right", GOOD_ORIGIN, "evil.example:<port>"),
  "host: 127.0.0.1, other port": c("right", GOOD_ORIGIN, "127.0.0.1:<other port>"),
  "host: localhost, other port": c("right", GOOD_ORIGIN, "localhost:<other port>"),
  // order of the gates
  "token: none + origin: none": c("none", null),
  "token: none + origin: foreign": c("none", FOREIGN),
  "token: wrong + origin: foreign": c("wrong", FOREIGN),
  "token: none + host: foreign": c("none", GOOD_ORIGIN, "evil.example:<port>"),
  "origin: foreign + host: foreign": c("right", FOREIGN, "evil.example:<port>"),
  "token: none + origin: foreign + host: foreign": c("none", FOREIGN, "evil.example:<port>"),
  "token: none + origin: none + host: foreign": c("none", null, "evil.example:<port>"),
};

const HTTP_CASES: Record<string, Case> = {
  ...SHARED_CASES,
  "token: bare (no scheme)": c("bare"),
  "token: lowercase scheme": c("lowercase scheme"),
  "token: double space after scheme": c("double space"),
  "token: in Sec-WebSocket-Protocol": c("in subprotocol"),
  "token: in Sec-WebSocket-Protocol + origin: none": c("in subprotocol", null),
};

const WS_CASES: Record<string, Case> = {
  ...SHARED_CASES,
  "token: in Authorization": c("in authorization"),
  "token: Bearer <token> as subprotocol": c("bearer subprotocol"),
  "token: listed with another subprotocol": c("subprotocol list"),
  "token: in Authorization + origin: none": c("in authorization", null),
};

function tokenHeaders(t: Token, token: string): Record<string, string> {
  switch (t) {
    case "none": return {};
    case "wrong": return { authorization: `Bearer ${WRONG_TOKEN}`, "sec-websocket-protocol": WRONG_TOKEN };
    case "right": return { authorization: `Bearer ${token}`, "sec-websocket-protocol": token };
    case "bare": return { authorization: token };
    case "lowercase scheme": return { authorization: `bearer ${token}` };
    case "double space": return { authorization: `Bearer  ${token}` };
    case "in subprotocol": return { "sec-websocket-protocol": token };
    case "in authorization": return { authorization: `Bearer ${token}` };
    case "bearer subprotocol": return { "sec-websocket-protocol": `Bearer ${token}` };
    case "subprotocol list": return { "sec-websocket-protocol": `${token}, other` };
  }
}

/** The token headers a case sends on a row: HTTP rows send no subprotocol, WS rows no Authorization, unless the case is about exactly that. */
function caseHeaders(cs: Case, ws: boolean, d: Daemon): Record<string, string> {
  const all = tokenHeaders(cs.token, d.token);
  const keep = ws
    ? (k: string) => k === "sec-websocket-protocol" || cs.token === "in authorization"
    : (k: string) => k === "authorization" || cs.token === "in subprotocol";
  const h = Object.fromEntries(Object.entries(all).filter(([k]) => keep(k)));
  if (cs.origin !== null) h.origin = cs.origin;
  return h;
}

function hostHeader(h: HostKind, port: number): string {
  const other = port === 65535 ? port - 1 : port + 1;
  return h.replace("<port>", String(port)).replace("<other port>", String(other));
}

// ── One request over a raw socket ─────────────────────────────────────────────────────────────

interface Answer {
  status: number;
  headers: Map<string, string>;
  body: string;
}

const CRLF = "\r\n";

/** Sends one HTTP/1.1 request exactly as written and reads one answer (a 101 ends at its headers). */
function rawRequest(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<Answer> {
  const lines = [`${method} ${path} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
  if (body !== undefined) lines.push("content-type: application/json", `content-length: ${Buffer.byteLength(body)}`);
  else if (method === "POST" || method === "PUT" || method === "PATCH") lines.push("content-length: 0");
  const request = lines.join(CRLF) + CRLF + CRLF + (body ?? "");
  return new Promise<Answer>((resolve, reject) => {
    const sock = createConnection({ host: "127.0.0.1", port });
    let buf = Buffer.alloc(0);
    let settled = false;
    const finish = (err: Error | undefined, a?: Answer): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve(a as Answer);
    };
    const timer = setTimeout(() => finish(new Error(`no answer to ${method} ${path} in 15 s`)), 15_000);
    const tryParse = (ended: boolean): void => {
      const end = buf.indexOf(CRLF + CRLF);
      if (end < 0) {
        if (ended) finish(new Error(`connection closed before an answer to ${method} ${path}`));
        return;
      }
      const head = buf.subarray(0, end).toString("latin1").split(CRLF);
      const status = Number(head[0]?.split(" ")[1]);
      const hs = new Map<string, string>();
      for (const line of head.slice(1)) {
        const i = line.indexOf(":");
        const k = line.slice(0, i).trim().toLowerCase();
        const v = line.slice(i + 1).trim();
        hs.set(k, hs.has(k) ? `${hs.get(k)}, ${v}` : v);
      }
      const rest = buf.subarray(end + 4);
      if (status === 101 || status === 204 || status === 304 || method === "HEAD") return finish(undefined, { status, headers: hs, body: "" });
      const len = hs.get("content-length");
      if (len !== undefined) {
        if (rest.length >= Number(len)) finish(undefined, { status, headers: hs, body: rest.subarray(0, Number(len)).toString("utf8") });
        else if (ended) finish(new Error(`short body for ${method} ${path}`));
        return;
      }
      if (/chunked/i.test(hs.get("transfer-encoding") ?? "")) {
        const decoded = dechunk(rest);
        if (decoded !== undefined) finish(undefined, { status, headers: hs, body: decoded });
        else if (ended) finish(new Error(`cut chunked body for ${method} ${path}`));
        return;
      }
      if (ended) finish(undefined, { status, headers: hs, body: rest.toString("utf8") });
    };
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      tryParse(false);
    });
    sock.on("end", () => tryParse(true));
    sock.on("error", (e) => finish(e));
    sock.write(request);
  });
}

/** The body of a complete chunked transfer, or undefined while it is not complete yet. */
function dechunk(b: Buffer): string | undefined {
  const parts: Buffer[] = [];
  let at = 0;
  for (;;) {
    const eol = b.indexOf(CRLF, at);
    if (eol < 0) return undefined;
    const size = parseInt(b.subarray(at, eol).toString("latin1"), 16);
    if (Number.isNaN(size)) return undefined;
    if (size === 0) return Buffer.concat(parts).toString("utf8");
    if (b.length < eol + 2 + size + 2) return undefined;
    parts.push(b.subarray(eol + 2, eol + 2 + size));
    at = eol + 2 + size + 2;
  }
}

// ── Recording ─────────────────────────────────────────────────────────────────────────────────

/** Headers a cell records: those the wrapper stamps (vary, access-control-*) and, for a gate's answer, content-type. */
function recordedHeaders(h: Map<string, string>, withContentType: boolean): string[] {
  return [...h.entries()]
    .filter(([k]) => k === "vary" || k.startsWith("access-control-") || (withContentType && k === "content-type"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}: ${v}`);
}

/** On a real route, a 401 or 403 (or any answer to a preflight) is a gate's; anything else got through to the handler. */
function isGateAnswer(row: Row, a: Answer): boolean {
  return row.kind !== "route" || a.status === 401 || a.status === 403;
}

function cell(row: Row, a: Answer): string {
  if (a.status === 101) return [UPGRADED, ...recordedHeaders(a.headers, false)].join(" | ");
  if (!isGateAnswer(row, a)) return [THROUGH, ...recordedHeaders(a.headers, false)].join(" | ");
  return [`${a.status} ${a.body === "" ? "(no body)" : a.body}`, ...recordedHeaders(a.headers, true)].join(" | ");
}

async function ask(d: Daemon, row: Row, cs: Case, ws: boolean): Promise<string> {
  const headers: Record<string, string> = { host: hostHeader(cs.host, d.port), ...caseHeaders(cs, ws, d) };
  if (ws) {
    Object.assign(headers, {
      connection: "Upgrade",
      upgrade: "websocket",
      // A constant nonce keeps every request the same; the daemon only echoes its hash.
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      "sec-websocket-version": "13",
    });
  } else {
    headers.connection = "close";
  }
  if (row.kind === "preflight") Object.assign(headers, { "access-control-request-method": "GET", "access-control-request-headers": "authorization" });
  const a = await rawRequest(d.port, row.method, row.path, headers, row.body === undefined ? undefined : JSON.stringify(row.body));
  return cell(row, a);
}

interface RecordedRow {
  row: string;
  kind: Kind;
  cells: Record<string, string>;
}

async function record(d: Daemon, rows: Row[], cases: Record<string, Case>, ws: boolean): Promise<RecordedRow[]> {
  const out: RecordedRow[] = [];
  for (const r of rows) {
    const cells: Record<string, string> = {};
    for (const [name, cs] of Object.entries(cases)) cells[name] = await ask(d, r, cs, ws);
    out.push({ row: ws ? `WS ${r.path}` : `${r.method} ${r.route}`, kind: r.kind, cells });
  }
  return out;
}

const describeCase = (cs: Case): string => `token ${cs.token}; origin ${cs.origin === null ? "(none)" : cs.origin}; host ${cs.host}`;

// ── The scenario ──────────────────────────────────────────────────────────────────────────────

let model: ScriptedModel | undefined;
const installs: Installation[] = [];

afterAll(async () => {
  for (const i of installs) await i.dispose();
  await model?.stop();
});

let matrix: {
  cases: { http: Record<string, string>; ws: Record<string, string> };
  everythingOn: { http: RecordedRow[]; ws: RecordedRow[] };
  everythingOff: { ws: RecordedRow[] };
};

beforeAll(async () => {
  model = new ScriptedModel(() => ({ text: "ok" }));
  // Everything on: voice enabled, external agents (the /bridge path) on.
  const on = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }), env: { AGENTIC_EXTERNAL_AGENTS: "1" } });
  installs.push(on);
  const dOn = await on.start();
  const httpOn = await record(dOn, HTTP_ROWS, HTTP_CASES, false);
  const wsOn = await record(dOn, WS_ROWS, WS_CASES, true);
  await on.stop();
  // Everything off: voice disabled, no external agents. Only the socket paths depend on a switch.
  const off = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: false } }) });
  installs.push(off);
  const dOff = await off.start();
  const wsOff = await record(dOff, WS_ROWS, WS_CASES, true);
  await off.stop();
  matrix = {
    cases: {
      http: Object.fromEntries(Object.entries(HTTP_CASES).map(([k, v]) => [k, describeCase(v)])),
      ws: Object.fromEntries(Object.entries(WS_CASES).map(([k, v]) => [k, describeCase(v)])),
    },
    everythingOn: { http: httpOn, ws: wsOn },
    everythingOff: { ws: wsOff },
  };
}, 180_000);

test("access matrix: every row, every case, both daemon configurations (snapshot)", () => {
  expect(matrix.everythingOn.http).toHaveLength(HTTP_ROWS.length);
  expect(matrix.everythingOn.ws).toHaveLength(WS_ROWS.length);
  expect(matrix.everythingOff.ws).toHaveLength(WS_ROWS.length);
  expectSnapshot("access-matrix-full", matrix);
});

test("access matrix control: the good case gets through on every real route", () => {
  const shut = matrix.everythingOn.http.filter((r) => r.kind === "route" && !r.cells.good!.startsWith(THROUGH)).map((r) => `${r.row}: ${r.cells.good}`);
  expect(shut).toEqual([]);
});
