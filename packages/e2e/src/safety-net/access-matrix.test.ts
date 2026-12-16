/**
 * The full access matrix of today's dispatch: a reference snapshot for the route table.
 *
 * Today each surface does its own gates and its own dispatch: index.ts (Host guard for
 * /connectors and /memory, the WebSocket token and Origin gates, the fall-through for any other
 * path), and the route files it calls (connectors/http-routes.ts, memory/http-routes.ts,
 * rituals/http-routes.ts, settings/http-routes.ts, proactivity/http.ts). This scenario asks every
 * route, every route with every other method, per surface an unknown path and a CORS preflight,
 * path edges (trailing slashes, case, encoded and dot segments, parameter shapes, query strings),
 * unknown paths with every kind of method and body, bodies just over each limit, at it and empty
 * ones, per-route limits, paths that share a surface's prefix but not its "/", other methods
 * outside the surfaces, duplicate and upper-case headers, plain HTTP to the socket paths and WebSocket upgrades,
 * id shapes the route patterns refuse, per write route whether it reads its body and what a body
 * just over its limit gets, in many combinations of token × Origin × Host, in two daemon
 * configurations, and records what comes back in snapshots-temp/access-matrix-full.json. A router
 * that replaces the dispatch must give the same file.
 *
 * It judges nothing: whether an answer is right is not this test's question. The one control is
 * that on every real route the good case (right token, the overlay's Origin, the loopback Host) is
 * answered by the route itself, not by the surface's fallback (unknown path or wrong method): the
 * route inputs are chosen so that the handler's answer differs from that fallback.
 *
 * Every request goes over a raw TCP socket (Bun.connect), so the Host header is exactly the one
 * written here. A cell is the status, the body and every response header but the transport ones in
 * UNRECORDED_HEADERS (etag as present only, a subprotocol that echoes the token as <token>), so a
 * header a router adds or drops shows. Bodies with volatile data (ids,
 * revisions, ports, paths) are recorded as their sorted top-level JSON keys. Answers that differ by
 * platform past the gates are recorded as "through the gates" (see Recording below).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { expectSnapshot, Installation, localModelSettings, type Daemon } from "./harness.js";
import { hasToolResult, lastUserText, ScriptedModel, type ModelReply, type SeenRequest } from "./scripted-model.js";

const ID = "00000000-0000-4000-8000-000000000000";
const WRONG_TOKEN = "0".repeat(64);
/** A WebSocket key: any 16 bytes, base64. Built here so no key-shaped literal is in the file. */
const WS_NONCE = Buffer.from("the sample nonce").subarray(0, 16).toString("base64");
const THROUGH = "through the gates";
const UPGRADED = "101 upgraded";
/** Three connectors in connectors.json, all disabled (nothing is spawned or fetched). */
const SEEDED = "seeded";
const DOOMED = "doomed";
/** Removed by the DELETE body-not-JSON row, so that row records the route's own answer. */
const SPARE = "spare";
/** Replaced at request time by the id of a ritual created before the rows run. */
const RITUAL = "<ritual>";
/** Replaced at request time by the id of a second ritual, which no row removes. */
const RITUAL2 = "<second ritual>";
/** Replaced at request time by the id of a commitment the model saved before the rows run. */
const COMMITMENT = "<commitment>";

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────

type Kind =
  | "route"
  | "unknown path"
  | "wrong method"
  | "preflight"
  | "path edge"
  | "outside the surfaces"
  | "websocket"
  | "body"
  | "header form";
/**
 * How a route row records an answer that got past the gates:
 * body: status and body; shape: status, content-type and the body's sorted top-level JSON keys
 * (the body holds ids, revisions, ports or paths); platform: "through the gates" and the headers.
 */
type Recording = "body" | "shape" | "platform";
type CaseSet = "http" | "ws" | "http reduced" | "ws reduced" | "header forms" | "http reduced + subprotocol" | "good and no token";
interface Row {
  kind: Kind;
  method: string;
  /** The path as written in the code (the row's name). */
  route: string;
  /** The path requested. */
  path: string;
  body?: unknown;
  /** Sent as it is instead of the JSON of `body` (a body that is not JSON, or one of an exact size). */
  rawBody?: string;
  /** Send the body chunked, with no Content-Length (the size is known only while it streams). */
  chunked?: boolean;
  /** The Content-Type of a body (default application/json). */
  contentType?: string;
  recording?: Recording;
  cases: CaseSet;
}

const opt = (body: unknown, recording: Recording | undefined) => ({ ...(body !== undefined ? { body } : {}), ...(recording ? { recording } : {}) });
const route = (method: string, r: string, path: string = r, body?: unknown, recording?: Recording): Row => ({ kind: "route", method, route: r, path, cases: "http", ...opt(body, recording) });
const other = (kind: Kind, method: string, path: string, cases: CaseSet = "http", body?: unknown): Row => ({ kind, method, route: path, path, cases, ...opt(body, undefined) });
const rowName = (r: Row, ws: boolean): string => (ws ? `WS ${r.path}` : `${r.method} ${r.route}`);

/**
 * Read from the code: every HTTP route each surface answers. The inputs are harmless and chosen so
 * that the handler's answer is not the surface's fallback 404/405 (a 400 for a bad body, a 200 on
 * a GET, a domain error), so a route missing from a router shows in the snapshot.
 */
const ROUTES: Row[] = [
  // connectors/http-routes.ts
  route("GET", "/connectors/oauth/callback", "/connectors/oauth/callback?state=unknown&code=unknown"),
  route("GET", "/connectors"),
  route("POST", "/connectors", "/connectors", {}),
  route("POST", "/connectors/import/claude-desktop", "/connectors/import/claude-desktop", {}),
  route("POST", "/connectors/apps/call", "/connectors/apps/call", {}),
  route("POST", "/connectors/open-link", "/connectors/open-link", { url: "not a link" }),
  route("GET", "/connectors/catalog"),
  route("POST", "/connectors/catalog/:entry/add", "/connectors/catalog/notion/add", { unknown: 1 }),
  route("POST", "/connectors/:id/oauth/start", `/connectors/${SEEDED}/oauth/start`, {}),
  route("POST", "/connectors/:id/check", `/connectors/${SEEDED}/check`, {}),
  route("PATCH", "/connectors/:id", `/connectors/${SEEDED}`, { enabled: "not a boolean" }),
  // Removes DOOMED: the first case through the gates gets 204, every later one 404.
  route("DELETE", "/connectors/:id", `/connectors/${DOOMED}`),
  // memory/http-routes.ts
  route("GET", "/memory/threads"),
  route("GET", "/memory/thread/:id", `/memory/thread/${ID}`),
  route("POST", "/memory/forget", "/memory/forget", { target_type: "fact", fact_id: ID }),
  route("POST", "/memory/edit", "/memory/edit", { target_type: "fact", fact_id: ID, replacement: "x" }),
  // rituals/http-routes.ts
  route("GET", "/rituals", "/rituals", undefined, "shape"),
  route("POST", "/rituals", "/rituals", {}),
  route("POST", "/rituals/runs/:id/start", `/rituals/runs/${ID}/start`, {}),
  route("POST", "/rituals/runs/:id/skip", `/rituals/runs/${ID}/skip`, {}),
  // Removes the ritual made before the rows: the first case through the gates gets 200, later ones 404.
  route("POST", "/rituals/:id/delete", `/rituals/${RITUAL}/delete`, {}),
  route("POST", "/rituals/:id", `/rituals/${ID}`, { name: 1 }),
  // Removes the commitment made before the rows: the first case through the gates gets 200, later ones 404.
  route("POST", "/commitments/:id/delete", `/commitments/${COMMITMENT}/delete`, {}),
  route("POST", "/commitments/:id", `/commitments/${ID}`, { status: "no-such-status" }),
  // settings/http-routes.ts
  route("GET", "/settings", "/settings", undefined, "shape"),
  route("PUT", "/settings", "/settings", { version: 999 }),
  // Past the token: the key setter exists on macOS only (404 elsewhere), before the method check.
  route("POST", "/settings/key", "/settings/key", { provider: "no-such-provider", value: "x" }, "platform"),
  route("GET", "/settings/voice-models", "/settings/voice-models", undefined, "shape"),
  // Past the token: downloads exist on macOS only (409 downloads_off elsewhere), before the body is read.
  route("POST", "/settings/voice-models/download", "/settings/voice-models/download", { model: "no-such-model" }, "platform"),
  route("POST", "/settings/voice-models/remove", "/settings/voice-models/remove", { model: "no-such-model" }),
  route("GET", "/settings/local-models", "/settings/local-models?endpoint=no-such-endpoint"),
  route("GET", "/settings/turns"),
  // proactivity/http.ts
  route("GET", "/proactive", "/proactive", undefined, "shape"),
  route("GET", "/proactive/status", "/proactive/status", undefined, "shape"),
  route("POST", "/proactive/items/:id", `/proactive/items/${ID}`, {}),
  route("POST", "/proactive/unmute", "/proactive/unmute", {}),
  route("POST", "/proactive/restore", "/proactive/restore", {}),
  route("POST", "/proactive/offer", "/proactive/offer", {}),
];

/**
 * Rows whose good case cannot show here that the route exists: its answer equals the surface's
 * fallback (404 not_found) unless a record exists, and no route makes one cheaply.
 */
const EXISTENCE_NOT_PROVABLE: Record<string, string> = {
  "POST /rituals/runs/:id/skip": "skip looks the run up before anything else; runs are made only by the scheduler, at a ritual's time on the real clock",
};

/** Per surface: an unknown path under its prefix, a few wrong methods with the full case set, a preflight. */
const SURFACE_ROWS: Row[] = [
  other("unknown path", "GET", "/connectors/no/such/path"),
  other("wrong method", "PUT", "/connectors"),
  other("wrong method", "POST", "/connectors/oauth/callback"),
  other("preflight", "OPTIONS", "/connectors"),
  other("unknown path", "GET", "/memory/no-such-path"),
  other("wrong method", "DELETE", "/memory/threads"),
  other("preflight", "OPTIONS", "/memory/threads"),
  other("unknown path", "GET", "/rituals/no/such/path"),
  other("unknown path", "POST", "/commitments/no/such/path", "http", {}),
  other("wrong method", "DELETE", "/rituals"),
  other("preflight", "OPTIONS", "/rituals"),
  // Outside the settings surface: isSettingsPath matches exact paths only, so this reaches the
  // WebSocket fall-through in index.ts.
  other("unknown path", "GET", "/settings/no-such-path"),
  other("wrong method", "DELETE", "/settings"),
  other("preflight", "OPTIONS", "/settings"),
  other("unknown path", "GET", "/proactive/no-such-path"),
  other("unknown path", "POST", "/proactive/no-such-path", "http", {}),
  other("wrong method", "DELETE", "/proactive/status"),
  other("preflight", "OPTIONS", "/proactive"),
];

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/** Every route with every method none of its path's routes take (reduced case set). */
function wrongMethodRows(): Row[] {
  const byRoute = new Map<string, Row[]>();
  for (const r of ROUTES) byRoute.set(r.route, [...(byRoute.get(r.route) ?? []), r]);
  const listed = new Set([...ROUTES, ...SURFACE_ROWS].map((r) => `${r.method} ${r.route}`));
  const out: Row[] = [];
  for (const [r, rows] of byRoute) {
    const path = rows.find((x) => x.method !== "DELETE")?.path ?? rows[0]!.path;
    for (const m of METHODS) {
      if (rows.some((x) => x.method === m) || listed.has(`${m} ${r}`)) continue;
      // /settings/key: past the token the setter is checked before the method (platform).
      // A preflight is answered before that check, on every platform.
      out.push({ kind: "wrong method", method: m, route: r, path, cases: "http reduced", ...(r === "/settings/key" && m !== "OPTIONS" ? { recording: "platform" as const } : {}) });
    }
  }
  return out;
}

/** Paths each surface's prefix or dispatch code answers in its own way. */
const EDGE_ROWS: Row[] = [
  // memory/http-routes.ts decodes the id before it checks the token.
  other("path edge", "GET", "/memory/thread/%ZZ", "http reduced"),
  ...["/rituals/", "/connectors/", "/proactive/", "/memory/", "/memory/threads/", "/settings/"].map((p) => other("path edge", "GET", p, "http reduced")),
  ...["/Settings", "//rituals", "/connectors%2Fcatalog"].map((p) => other("path edge", "GET", p, "http reduced")),
  // Dot segments are resolved before dispatch: this is GET /settings, whose body holds the model's port.
  { ...other("path edge", "GET", "/x/../settings", "http reduced"), recording: "shape" },
  other("preflight", "OPTIONS", "/settings/no-such-path", "http reduced"),
  // Named apart from the wrong-method row OPTIONS /connectors/oauth/callback (same request, other kind).
  { kind: "preflight", method: "OPTIONS", route: "/connectors/oauth/callback (preflight)", path: "/connectors/oauth/callback", cases: "http reduced" },
  other("preflight", "OPTIONS", "/memory/x", "http reduced"),
];

/** Plain HTTP (no upgrade) to paths no HTTP surface takes. */
const OUTSIDE_ROWS: Row[] = [
  other("outside the surfaces", "GET", "/"),
  other("outside the surfaces", "GET", "/no-such-surface"),
  // index.ts takes "/memory/" as the memory prefix, not "/memory".
  other("outside the surfaces", "GET", "/memory"),
  // isRitualsPath takes "/commitments/" as a prefix, never "/commitments" itself.
  other("outside the surfaces", "GET", "/commitments"),
  other("outside the surfaces", "GET", "/voice"),
  other("outside the surfaces", "GET", "/bridge"),
];

/** A row whose name is not its path (two rows ask the same path in different ways). */
const named = (kind: Kind, method: string, name: string, path: string, cases: CaseSet, extra: Partial<Row> = {}): Row => ({ kind, method, route: name, path, cases, ...extra });

/** Percent-encoded paths: dispatch compares the raw pathname, so an encoded letter is another path. */
const ENCODED_ROWS: Row[] = [
  // Not the tokenless callback page: it is an unknown path behind the token.
  other("path edge", "GET", "/connectors/oauth/c%61llback?state=unknown&code=unknown", "http reduced"),
  // Not the settings surface: the WebSocket fall-through.
  other("path edge", "GET", "/%73ettings", "http reduced"),
  // The id is checked as written, so the seeded connector is not found.
  other("path edge", "POST", `/connectors/see%64ed/check`, "http reduced", {}),
  // The memory thread route decodes its id itself.
  other("path edge", "GET", "/memory/thread/%61bc", "http reduced"),
];

/** Path parameters with more, fewer or empty segments. */
const PARAMETER_ROWS: Row[] = [
  // The thread pattern takes everything after /memory/thread/, slashes too.
  other("path edge", "GET", "/memory/thread/a/b", "http reduced"),
  other("path edge", "GET", "/memory/thread/", "http reduced"),
  // Rituals split the path on "/" and drop empty segments: both reach the start handler.
  other("path edge", "POST", `/rituals/runs/${ID}/start/extra/more`, "http reduced", {}),
  other("path edge", "POST", `/rituals//runs/${ID}/start/`, "http reduced", {}),
  other("path edge", "GET", "/connectors/oauth/callback/", "http reduced"),
  other("path edge", "GET", "/commitments/", "http reduced"),
];

/** Per surface an unknown path with the methods and bodies its fallback may treat differently. */
const UNKNOWN_PATHS = ["/connectors/no/such/path", "/memory/no-such-path", "/rituals/no/such/path", "/commitments/no/such/path", "/proactive/no-such-path"];
const UNKNOWN_ROWS: Row[] = UNKNOWN_PATHS.flatMap((p) => [
  other("unknown path", "DELETE", p, "http reduced"),
  other("unknown path", "PUT", p, "http reduced", {}),
  named("unknown path", "POST", `${p} (body not JSON)`, p, "http reduced", { rawBody: "not json" }),
  named("preflight", "OPTIONS", `${p} (unknown path)`, p, "http reduced"),
]);

/** A JSON body of exactly `bytes` bytes. */
const sized = (bytes: number, head = ""): string => `{${head}"pad":"${"x".repeat(bytes - `{${head}"pad":""}`.length)}"}`;
/**
 * Per surface one body just over its limit, with Content-Length and (where the code also counts
 * the bytes as they arrive) chunked with no Content-Length. Limits as written in the code:
 * connectors 1 MiB, rituals 16 KiB, settings 64 KiB, proactive 4 KiB and 32 KiB for /offer.
 * Memory has none of its own: its row records what a body the size of the settings limit gets.
 */
const OVER_LIMIT: Array<[string, string, number, boolean]> = [
  ["POST", "/connectors", 1024 * 1024 + 1, true],
  ["POST", "/memory/forget", 64 * 1024 + 1, false],
  ["POST", "/rituals", 16 * 1024 + 1, true],
  ["PUT", "/settings", 64 * 1024 + 1, true],
  ["POST", "/proactive/restore", 4 * 1024 + 1, true],
  ["POST", "/proactive/offer", 32 * 1024 + 1, true],
];
const BODY_ROWS: Row[] = [
  ...OVER_LIMIT.flatMap(([m, p, n, streamed]) => [
    named("body", m, `${p} (${n} bytes)`, p, "http reduced", { rawBody: sized(n) }),
    ...(streamed ? [named("body", m, `${p} (${n} bytes, chunked)`, p, "http reduced", { rawBody: sized(n), chunked: true })] : []),
  ]),
  // No body at all (Content-Length: 0) on a real route per surface.
  ...[
    ["POST", "/connectors/open-link"],
    ["POST", "/memory/forget"],
    ["POST", "/rituals"],
    ["POST", `/rituals/${ID}/delete`],
    ["PUT", "/settings"],
    ["POST", "/proactive/restore"],
  ].map(([m, p]) => named("body", m!, `${p} (no body)`, p!, "http reduced")),
];

/** A query string on a real GET route per surface (the proactive one is the overlay's own call). */
const QUERY_ROWS: Row[] = [
  other("path edge", "GET", "/connectors/catalog?x=1", "http reduced"),
  other("path edge", "GET", "/memory/threads?x=1", "http reduced"),
  { ...other("path edge", "GET", "/rituals?x=1", "http reduced"), recording: "shape" },
  other("path edge", "GET", "/settings/turns?x=1", "http reduced"),
  { ...other("path edge", "GET", "/proactive?epoch=&after=", "http reduced"), recording: "shape" },
];

/** Duplicate Authorization headers and upper-case header names, on one route per surface. */
const headerRow = (p: string, recording?: Recording): Row => named("header form", "GET", `${p} (header forms)`, p, "header forms", recording ? { recording } : {});
const HEADER_ROWS: Row[] = [
  headerRow("/connectors"),
  headerRow("/memory/threads"),
  headerRow("/rituals", "shape"),
  headerRow("/settings/turns"),
  headerRow("/proactive/status", "shape"),
];

/**
 * Other methods on paths no HTTP surface takes: they reach the socket gates in index.ts like a GET.
 * The subprotocol case shows what lies past the token gate there.
 */
const OUTSIDE_METHOD_ROWS: Row[] = [
  other("outside the surfaces", "POST", "/no-such-surface", "http reduced + subprotocol", {}),
  other("outside the surfaces", "DELETE", "/", "http reduced + subprotocol"),
  other("outside the surfaces", "PUT", "/settings/no-such-path", "http reduced + subprotocol"),
  other("outside the surfaces", "POST", "/voice", "http reduced + subprotocol"),
  other("outside the surfaces", "POST", "/bridge", "http reduced + subprotocol"),
];

/**
 * Bodies per route: each limit is the route's own (the offer takes more than the rest of its
 * surface; unmute never reads its body), and a body of exactly the limit is read. The bodies at the
 * limit are valid JSON that fails the route's validation, so nothing is saved.
 */
const AT_LIMIT: Array<[string, string, number, string]> = [
  ["POST", "/rituals", 16 * 1024, ""],
  ["POST", "/proactive/restore", 4 * 1024, ""],
  ["PUT", "/settings", 64 * 1024, '"version":999,'],
  ["POST", "/connectors", 1024 * 1024, ""],
];
const ROUTE_BODY_ROWS: Row[] = [
  named("body", "POST", `/proactive/offer (${32 * 1024} bytes)`, "/proactive/offer", "http reduced", { rawBody: sized(32 * 1024) }),
  named("body", "POST", "/proactive/unmute (body not JSON)", "/proactive/unmute", "http reduced", { rawBody: "not json" }),
  named("body", "POST", `/proactive/unmute (${4 * 1024 + 1} bytes)`, "/proactive/unmute", "http reduced", { rawBody: sized(4 * 1024 + 1) }),
  ...AT_LIMIT.map(([m, p, n, head]) => named("body", m, `${p} (${n} bytes, the limit)`, p, "http reduced", { rawBody: sized(n, head) })),
];

/** Rituals split the path on "/": extra or empty segments around the POST routes. */
const RITUAL_SEGMENT_ROWS: Row[] = [
  // Not the delete route: one segment too many. The ritual is still there (the next row).
  other("path edge", "POST", `/rituals/${RITUAL2}/delete/extra`, "http reduced", {}),
  // An empty update: the ritual's own view when it exists, 404 when it does not.
  { ...named("path edge", "POST", `/rituals/${RITUAL2} (still there)`, `/rituals/${RITUAL2}`, "http reduced", { body: {} }), recording: "shape" },
  // Removes it again (the first case through the gates gets 200, later ones 404), so no row after
  // this one sees a second ritual.
  named("path edge", "POST", `/rituals/${RITUAL2}/delete (clean up)`, `/rituals/${RITUAL2}/delete`, "http reduced", { body: {} }),
  other("path edge", "POST", "/rituals/", "http reduced", {}),
  other("path edge", "POST", `/rituals/${ID}/`, "http reduced", { name: 1 }),
  other("path edge", "POST", `/commitments/${ID}/`, "http reduced", { status: "no-such-status" }),
];

/** Paths that share a surface's prefix but not its "/". */
const PREFIX_ROWS: Row[] = ["/proactive-x", "/rituals-x", "/memory-x", "/settings-x"].map((p) => other("outside the surfaces", "GET", p));

/** Per surface with POST routes: one JSON POST route with a query string, and with a text/plain body. */
const POST_PER_SURFACE: Array<[string, string, unknown]> = [
  ["POST", "/connectors/open-link", { url: "not a link" }],
  ["POST", "/memory/forget", { target_type: "fact", fact_id: ID }],
  ["POST", "/rituals", {}],
  ["POST", "/settings/voice-models/remove", { model: "no-such-model" }],
  ["POST", "/proactive/restore", {}],
];
const POST_FORM_ROWS: Row[] = [
  ...POST_PER_SURFACE.map(([m, p, body]) => other("path edge", m, `${p}?x=1`, "http reduced", body)),
  ...POST_PER_SURFACE.map(([m, p, body]) => named("body", m, `${p} (text/plain)`, p, "http reduced", { body, contentType: "text/plain" })),
  other("path edge", "POST", "/memory/forget/", "http reduced", { target_type: "fact", fact_id: ID }),
  other("path edge", "PATCH", `/connectors/${SEEDED}/`, "http reduced", { enabled: "not a boolean" }),
];

/**
 * Ids that fit any one segment but not the route's own pattern (proactivity ITEM_RE: 36 characters
 * of lower-case hex and "-"). Connector and catalog ids are checked against CONNECTOR_ID_RE too,
 * but only ids that fit it can be stored, so a looser pattern would answer the same 404 there.
 */
const ID_SHAPE_ROWS: Row[] = [
  other("path edge", "POST", "/proactive/items/not-a-uuid", "http reduced", {}),
  other("path edge", "POST", `/proactive/items/${ID.slice(0, -1)}A`, "http reduced", {}),
  // The commitment route takes exactly two segments: one more is no route.
  other("path edge", "POST", `/commitments/${ID}/extra`, "http reduced", { status: "no-such-status" }),
];

const SURFACES = ["/connectors", "/memory", "/rituals", "/commitments", "/settings", "/proactive"];
const surfaceOf = (path: string): string => {
  const s = SURFACES.find((p) => path === p || path.startsWith(`${p}/`)) ?? "";
  return s === "/commitments" ? "/rituals" : s;
};

/** The rows above, by name: a generated row that one of them already asks is not added again. */
const EARLIER_NAMES = new Set(
  [...ROUTES, ...SURFACE_ROWS, ...EDGE_ROWS, ...OUTSIDE_ROWS, ...ENCODED_ROWS, ...PARAMETER_ROWS, ...UNKNOWN_ROWS, ...BODY_ROWS, ...QUERY_ROWS, ...HEADER_ROWS, ...OUTSIDE_METHOD_ROWS, ...ROUTE_BODY_ROWS, ...RITUAL_SEGMENT_ROWS, ...PREFIX_ROWS, ...POST_FORM_ROWS, ...ID_SHAPE_ROWS].map((r) => rowName(r, false)),
);
const isNew = (r: Row): boolean => !EARLIER_NAMES.has(rowName(r, false));
/** A route row's path with the record a delete row removes replaced by an id no record has (nothing is removed). */
const harmlessPath = (r: Row): string => r.path.replace(RITUAL, ID).replace(COMMITMENT, ID);
/** Platform-dependent past the gates stays so on every row of that route. */
const platformOf = (r: Row): Partial<Row> => (r.recording === "platform" ? { recording: "platform" } : {});

/**
 * Every write route with a body that is not JSON: whether the route reads its body before it answers.
 * The connector delete asks SPARE, which still exists: a route that does not read its body removes it
 * (204), one that does refuses the body.
 */
const bodyReadPath = (r: Row): string => (r.method === "DELETE" && r.route === "/connectors/:id" ? `/connectors/${SPARE}` : harmlessPath(r));
const BODY_READ_ROWS: Row[] = ROUTES.filter((r) => ["POST", "PUT", "PATCH", "DELETE"].includes(r.method))
  .map((r) => named("body", r.method, `${r.route} (body not JSON)`, bodyReadPath(r), "http reduced", { rawBody: "not json", ...platformOf(r) }))
  .filter(isNew);

/**
 * The body limit each route reads up to, as written in the code: connectors 1 MiB, rituals 16 KiB,
 * settings 64 KiB, proactive 4 KiB and 32 KiB for /offer. Memory has none of its own: its rows
 * record what a body one byte over the settings limit gets.
 */
const LIMIT_BY_SURFACE: Record<string, number> = { "/connectors": 1024 * 1024, "/memory": 64 * 1024, "/rituals": 16 * 1024, "/settings": 64 * 1024, "/proactive": 4 * 1024 };
const limitOf = (r: Row): number => (r.route === "/proactive/offer" ? 32 * 1024 : LIMIT_BY_SURFACE[surfaceOf(r.route)]!);
/** Write routes that never read their body (their body-not-JSON rows show it: the good case gets the route's own answer), so no limit applies. */
const BODY_NOT_READ = new Set(["POST /connectors/:id/check", "POST /connectors/:id/oauth/start", "DELETE /connectors/:id", "POST /proactive/unmute"]);
/** Every route that reads a body, with one just over its limit (Content-Length declared). */
const LIMIT_ROWS: Row[] = ROUTES.filter((r) => ["POST", "PUT", "PATCH"].includes(r.method) && !BODY_NOT_READ.has(rowName(r, false)))
  .map((r) => named("body", r.method, `${r.route} (${limitOf(r) + 1} bytes)`, harmlessPath(r), "good and no token", { rawBody: sized(limitOf(r) + 1), ...platformOf(r) }))
  .filter(isNew);

/** More bodies of exactly a route's limit: valid JSON that the route reads and refuses. */
const MORE_AT_LIMIT: Array<[string, string, number, string]> = [["POST", "/settings/voice-models/remove", 64 * 1024, '"model":"no-such-model",']];
const MORE_AT_LIMIT_ROWS: Row[] = MORE_AT_LIMIT.map(([m, p, n, head]) => named("body", m, `${p} (${n} bytes, the limit)`, p, "http reduced", { rawBody: sized(n, head) }));

const HTTP_ROWS: Row[] = [
  ...ROUTES,
  ...SURFACE_ROWS,
  ...wrongMethodRows(),
  ...EDGE_ROWS,
  ...OUTSIDE_ROWS,
  ...ENCODED_ROWS,
  ...PARAMETER_ROWS,
  ...UNKNOWN_ROWS,
  ...BODY_ROWS,
  ...QUERY_ROWS,
  ...HEADER_ROWS,
  // Added later: appended, so the rows above keep their places.
  ...OUTSIDE_METHOD_ROWS,
  ...ROUTE_BODY_ROWS,
  ...RITUAL_SEGMENT_ROWS,
  ...PREFIX_ROWS,
  ...POST_FORM_ROWS,
  ...ID_SHAPE_ROWS,
  ...BODY_READ_ROWS,
  ...LIMIT_ROWS,
  ...MORE_AT_LIMIT_ROWS,
];
const WS_ROWS: Row[] = [
  ...["/", "/voice", "/bridge", "/no-such-path"].map((p) => other("websocket", "GET", p, "ws")),
  ...["/voice?x=1", "/voice/", "/bridge/"].map((p) => other("websocket", "GET", p, "ws reduced")),
  // The settings surface takes an upgrade request like any GET: with the token in Authorization
  // it answers the settings view, whose body holds the model's port.
  { ...other("websocket", "GET", "/settings", "ws reduced"), recording: "shape" },
  // The socket paths are compared exactly, without the query string.
  ...["/bridge?x=1", "/BRIDGE", "/Voice"].map((p) => other("websocket", "GET", p, "ws reduced")),
  // Another HTTP surface takes an upgrade request like any GET.
  other("websocket", "GET", "/connectors", "ws reduced"),
];

// ── Cases (columns) ───────────────────────────────────────────────────────────────────────────

/** How the token is sent. HTTP surfaces read `Authorization: Bearer`, the socket gate the subprotocol. */
type Token =
  | "none"
  | "wrong"
  | "right"
  | "extended" // the right token with one more character
  | "empty" // HTTP: "Bearer " with nothing after it; WS: an empty subprotocol
  | "bare" // HTTP: the right token as the whole Authorization value, no scheme
  | "lowercase scheme" // HTTP: "bearer <token>"
  | "double space" // HTTP: "Bearer  <token>"
  | "in subprotocol" // HTTP: no Authorization; the right token as Sec-WebSocket-Protocol
  | "in authorization" // WS: no subprotocol; "Authorization: Bearer <token>"
  | "bearer subprotocol" // WS: subprotocol "Bearer <token>"
  | "subprotocol list" // WS: subprotocol "<token>, other"
  | "wrong then right" // HTTP: two Authorization headers, the wrong token first
  | "right then wrong"; // HTTP: two Authorization headers, the right token first

type HostKind =
  | "127.0.0.1:<port>"
  | "localhost:<port>"
  | "LOCALHOST:<port>"
  | "127.0.0.1"
  | "evil.example:<port>"
  | "127.0.0.1:<other port>"
  | "localhost:<other port>";

interface Case {
  token: Token;
  origin: string | null;
  host: HostKind;
  /** Authorization and Origin sent as AUTHORIZATION and ORIGIN. */
  upperCaseNames?: boolean;
}

const GOOD_ORIGIN = "tauri://localhost";
const FOREIGN = "https://evil.example";
const GOOD_HOST: HostKind = "127.0.0.1:<port>";
const c = (token: Token, origin: string | null = GOOD_ORIGIN, host: HostKind = GOOD_HOST): Case => ({ token, origin, host });

/** The reduced set: enough to show where the gates sit relative to dispatch. */
const REDUCED_CASES: Record<string, Case> = {
  good: c("right"),
  "token: none": c("none"),
  "origin: foreign": c("right", FOREIGN),
  "host: foreign": c("right", GOOD_ORIGIN, "evil.example:<port>"),
};

/** Columns every full row gets: the good case, every single-factor deviation of Origin and Host, and the order-revealing combinations. */
const SHARED_CASES: Record<string, Case> = {
  ...REDUCED_CASES,
  // token
  "token: wrong": c("wrong"),
  "token: right + one character": c("extended"),
  "token: empty": c("empty"),
  // Origin
  "origin: none": c("right", null),
  "origin: empty": c("right", ""),
  "origin: http://tauri.localhost": c("right", "http://tauri.localhost"),
  "origin: http://localhost:1420": c("right", "http://localhost:1420"),
  "origin: tauri://localhost.evil.example": c("right", "tauri://localhost.evil.example"),
  "origin: http://localhost:14200": c("right", "http://localhost:14200"),
  "origin: http://tauri.localhost:80": c("right", "http://tauri.localhost:80"),
  "origin: null (the string)": c("right", "null"),
  "origin: tauri://localhost/": c("right", "tauri://localhost/"),
  "origin: TAURI://LOCALHOST": c("right", "TAURI://LOCALHOST"),
  // Host
  "host: localhost:<port>": c("right", GOOD_ORIGIN, "localhost:<port>"),
  "host: LOCALHOST:<port>": c("right", GOOD_ORIGIN, "LOCALHOST:<port>"),
  "host: 127.0.0.1 (no port)": c("right", GOOD_ORIGIN, "127.0.0.1"),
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

const CASES: Record<CaseSet, Record<string, Case>> = {
  http: {
    ...SHARED_CASES,
    "token: bare (no scheme)": c("bare"),
    "token: lowercase scheme": c("lowercase scheme"),
    "token: double space after scheme": c("double space"),
    "token: in Sec-WebSocket-Protocol": c("in subprotocol"),
    "token: in Sec-WebSocket-Protocol + origin: none": c("in subprotocol", null),
  },
  ws: {
    ...SHARED_CASES,
    "token: in Authorization": c("in authorization"),
    "token: Bearer <token> as subprotocol": c("bearer subprotocol"),
    "token: listed with another subprotocol": c("subprotocol list"),
    "token: in Authorization + origin: none": c("in authorization", null),
  },
  "http reduced": REDUCED_CASES,
  "header forms": {
    good: c("right"),
    "token: none": c("none"),
    "authorization twice: wrong then right": c("wrong then right"),
    "authorization twice: right then wrong": c("right then wrong"),
    "names upper case": { ...c("right"), upperCaseNames: true },
    "names upper case + origin: foreign": { ...c("right", FOREIGN), upperCaseNames: true },
  },
  "ws reduced": {
    ...REDUCED_CASES,
    "origin: none": c("right", null),
    "token: in Authorization": c("in authorization"),
    "token: in Authorization + origin: none": c("in authorization", null),
  },
  // Plain HTTP outside the surfaces: the token as the socket gate reads it shows what lies past that gate.
  "http reduced + subprotocol": {
    ...REDUCED_CASES,
    "token: in Sec-WebSocket-Protocol": c("in subprotocol"),
  },
  // Large bodies: whether the limit sits before or after the token gate.
  "good and no token": { good: c("right"), "token: none": c("none") },
};

/** A header written once per value, in order, when it is a list. */
type Headers = Record<string, string | string[]>;

function tokenHeaders(t: Token, token: string): Headers {
  switch (t) {
    case "none": return {};
    case "wrong": return { authorization: `Bearer ${WRONG_TOKEN}`, "sec-websocket-protocol": WRONG_TOKEN };
    case "right": return { authorization: `Bearer ${token}`, "sec-websocket-protocol": token };
    case "extended": return { authorization: `Bearer ${token}x`, "sec-websocket-protocol": `${token}x` };
    case "empty": return { authorization: "Bearer ", "sec-websocket-protocol": "" };
    case "bare": return { authorization: token };
    case "lowercase scheme": return { authorization: `bearer ${token}` };
    case "double space": return { authorization: `Bearer  ${token}` };
    case "in subprotocol": return { "sec-websocket-protocol": token };
    case "in authorization": return { authorization: `Bearer ${token}` };
    case "bearer subprotocol": return { "sec-websocket-protocol": `Bearer ${token}` };
    case "subprotocol list": return { "sec-websocket-protocol": `${token}, other` };
    case "wrong then right": return { authorization: [`Bearer ${WRONG_TOKEN}`, `Bearer ${token}`] };
    case "right then wrong": return { authorization: [`Bearer ${token}`, `Bearer ${WRONG_TOKEN}`] };
  }
}

/** The token headers a case sends on a row: HTTP rows send no subprotocol, WS rows no Authorization, unless the case is about exactly that. */
function caseHeaders(cs: Case, ws: boolean, d: Daemon): Headers {
  const all = tokenHeaders(cs.token, d.token);
  const keep = ws
    ? (k: string) => k === "sec-websocket-protocol" || cs.token === "in authorization"
    : (k: string) => k === "authorization" || cs.token === "in subprotocol";
  const h: Headers = Object.fromEntries(Object.entries(all).filter(([k]) => keep(k)));
  if (cs.origin !== null) h.origin = cs.origin;
  return cs.upperCaseNames ? Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toUpperCase(), v])) : h;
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

/** A body in chunks of this size when it is sent chunked. */
const CHUNK = 1024;
const chunkedBody = (body: string): string => {
  const parts: string[] = [];
  for (let i = 0; i < body.length; i += CHUNK) {
    const part = body.slice(i, i + CHUNK);
    parts.push(`${Buffer.byteLength(part).toString(16)}${CRLF}${part}${CRLF}`);
  }
  return parts.join("") + `0${CRLF}${CRLF}`;
};

/** The request is written in pieces of at most this size, and no more once the answer has begun. */
const WRITE_PIECE = 64 * 1024;

/**
 * Sends one HTTP/1.1 request exactly as written and reads one answer (a 101 ends at its headers).
 *
 * A server may answer (413) without reading a large body and close: a write may then fail (EPIPE
 * or ECONNRESET) before or after the answer arrived. Bun's own socket keeps reading after a failed
 * write (node:net closes the socket and drops what was not read yet), and a complete answer (head
 * and declared body) wins over any error: the request fails only when no complete answer arrived.
 */
function rawRequest(port: number, method: string, path: string, headers: Headers, body?: string, chunked = false, contentType = "application/json"): Promise<Answer> {
  const lines = [`${method} ${path} HTTP/1.1`, ...Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}: ${x}`))];
  if (body !== undefined) lines.push(`content-type: ${contentType}`, chunked ? "transfer-encoding: chunked" : `content-length: ${Buffer.byteLength(body)}`);
  else if (method === "POST" || method === "PUT" || method === "PATCH") lines.push("content-length: 0");
  const request = Buffer.from(lines.join(CRLF) + CRLF + CRLF + (body === undefined ? "" : chunked ? chunkedBody(body) : body));
  return new Promise<Answer>((resolve, reject) => {
    let sock: Socket | undefined;
    let buf = Buffer.alloc(0);
    let settled = false;
    let error: Error | undefined;
    const finish = (err: Error | undefined, a?: Answer): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock?.terminate();
      if (err) reject(err);
      else resolve(a as Answer);
    };
    // Fired before `open`, there is no socket to close yet: `open` closes it (settled is set).
    const timer = setTimeout(() => finish(new Error(`no answer to ${method} ${path} in 15 s`)), 15_000);
    /** Resolves once the answer is complete; once the connection is over, an incomplete answer fails. */
    const tryParse = (ended: boolean): void => {
      const fail = (what: string): void => finish(new Error(error ? `${what} (${error.message})` : what));
      const end = buf.indexOf(CRLF + CRLF);
      if (end < 0) {
        if (ended) fail(`connection closed before an answer to ${method} ${path}`);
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
        else if (ended) fail(`short body for ${method} ${path}`);
        return;
      }
      if (/chunked/i.test(hs.get("transfer-encoding") ?? "")) {
        const decoded = dechunk(rest);
        if (decoded !== undefined) finish(undefined, { status, headers: hs, body: decoded });
        else if (ended) fail(`cut chunked body for ${method} ${path}`);
        return;
      }
      // No declared length: the body runs to a clean close; an error may have cut it.
      if (ended && error === undefined) finish(undefined, { status, headers: hs, body: rest.toString("utf8") });
      else if (ended) fail(`body cut for ${method} ${path}`);
    };
    // Writes pieces of at most WRITE_PIECE bytes for as long as the socket takes them whole or in
    // part (write returns the bytes taken); when it takes none, the rest waits for `drain`. Writes
    // nothing more once an answer byte has arrived, the request is settled, or a write failed.
    let at = 0;
    let writing = true;
    const writeMore = (s: Socket): void => {
      while (writing && !settled && buf.length === 0 && at < request.length) {
        const n = s.write(request.subarray(at, at + WRITE_PIECE));
        if (n < 0) writing = false; // the peer is gone: what it answered is still read
        if (n <= 0) return;
        at += n;
      }
    };
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(s) {
          sock = s;
          if (settled) {
            s.terminate();
            return;
          }
          writeMore(s);
        },
        drain: writeMore,
        data(_s, chunk) {
          buf = Buffer.concat([buf, chunk]);
          tryParse(false);
        },
        error(_s, e) {
          error = e;
        },
        end() {
          tryParse(true);
        },
        close(_s, e) {
          if (e) error ??= e;
          tryParse(true);
        },
      },
    }).catch((e: unknown) => finish(e instanceof Error ? e : new Error(String(e))));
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

/** Transport headers no cell records (framing, connection handling, the clock, the upgrade handshake). */
const UNRECORDED_HEADERS = new Set(["date", "content-length", "connection", "keep-alive", "transfer-encoding", "upgrade", "sec-websocket-accept"]);
/** Headers whose value names a revision or a moment: only that they are there is recorded. */
const VOLATILE_HEADERS = new Set(["etag", "last-modified"]);

/**
 * Every header of an answer but UNRECORDED_HEADERS, sorted, "through the gates" cells too: the
 * platform rows answer with Response.json on every platform (404, 405, 409, 400, 413 alike), so only
 * their status and body differ, never their headers. The token is never written, only where it is echoed.
 */
function recordedHeaders(h: Map<string, string>, token: string): string[] {
  return [...h.entries()]
    .filter(([k]) => !UNRECORDED_HEADERS.has(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}: ${VOLATILE_HEADERS.has(k) ? "<present>" : v.split(token).join("<token>")}`);
}

/** A JSON object body as its sorted top-level keys; anything else as it is. */
function shape(body: string): string {
  try {
    const v: unknown = JSON.parse(body);
    if (v !== null && typeof v === "object" && !Array.isArray(v)) return `keys ${JSON.stringify(Object.keys(v).sort())}`;
  } catch {
    // not JSON: recorded as it is
  }
  return body;
}

/** Bodies longer than this are recorded as their hash and length (the catalog alone is 2 kB). */
const MAX_INLINE_BODY = 240;
const digest = (body: string): string =>
  body.length <= MAX_INLINE_BODY ? body : `sha256 ${createHash("sha256").update(body).digest("hex").slice(0, 16)}, ${Buffer.byteLength(body)} bytes`;

function cell(row: Row, a: Answer, token: string): string {
  if (a.status === 101) return [UPGRADED, ...recordedHeaders(a.headers, token)].join(" | ");
  const gate = a.status === 401 || a.status === 403;
  if (!gate && row.recording === "platform") return [THROUGH, ...recordedHeaders(a.headers, token)].join(" | ");
  const body = a.body === "" ? "(no body)" : !gate && row.recording === "shape" ? shape(a.body) : digest(a.body);
  return [`${a.status} ${body}`, ...recordedHeaders(a.headers, token)].join(" | ");
}

interface Context {
  d: Daemon;
  ritualId: string;
  commitmentId: string;
  /** Made just before the first row that names it, so the rows before see no second ritual. */
  secondRitualId?: string;
}

async function ask(ctx: Context, row: Row, cs: Case, ws: boolean): Promise<Answer> {
  const { d } = ctx;
  const headers: Headers = { host: hostHeader(cs.host, d.port), ...caseHeaders(cs, ws, d) };
  if (ws) {
    Object.assign(headers, {
      connection: "Upgrade",
      upgrade: "websocket",
      // A constant nonce keeps every request the same; the daemon only echoes its hash.
      "sec-websocket-key": WS_NONCE,
      "sec-websocket-version": "13",
    });
  } else {
    headers.connection = "close";
  }
  if (row.kind === "preflight") Object.assign(headers, { "access-control-request-method": "GET", "access-control-request-headers": "authorization" });
  const body = row.rawBody ?? (row.body === undefined ? undefined : JSON.stringify(row.body));
  let path = row.path.replace(RITUAL, ctx.ritualId).replace(COMMITMENT, ctx.commitmentId);
  if (path.includes(RITUAL2)) {
    if (ctx.secondRitualId === undefined) {
      const made = await d.api<{ ritual: { id: string } }>("POST", "/rituals", { name: "Matrix kept", times: ["04:00"], enabled: false });
      if (made.status !== 200) throw new Error(`could not make the second ritual (${made.status})`);
      ctx.secondRitualId = made.body.ritual.id;
    }
    path = path.replace(RITUAL2, ctx.secondRitualId);
  }
  return rawRequest(d.port, row.method, path, headers, body, row.chunked === true, row.contentType);
}

interface RecordedRow {
  row: string;
  kind: Kind;
  cells: Record<string, string>;
}

/** Kept out of the snapshot: the good case's raw answer per row, for the control. */
type GoodAnswers = Map<string, Answer>;

async function record(ctx: Context, rows: Row[], ws: boolean, good: GoodAnswers): Promise<RecordedRow[]> {
  const out: RecordedRow[] = [];
  for (const r of rows) {
    const cells: Record<string, string> = {};
    for (const [name, cs] of Object.entries(CASES[r.cases])) {
      const a = await ask(ctx, r, cs, ws);
      if (name === "good") good.set(rowName(r, ws), a);
      cells[name] = cell(r, a, ctx.d.token);
    }
    out.push({ row: rowName(r, ws), kind: r.kind, cells });
  }
  return out;
}

/** The words of the one turn before the rows: the scripted model saves a commitment on it. */
const COMMITMENT_ASK = "Matrix: I promise to water the plants.";

/** Answers "ok" to everything but the commitment turn, where it calls commitments_save once. */
function brain(req: SeenRequest): ModelReply {
  const save = req.tools.find((t) => t.name === "commitments_save");
  if (req.stream && save && lastUserText(req) === COMMITMENT_ASK && !hasToolResult(req)) {
    return { toolCalls: [{ name: save.name, arguments: { items: [{ text: "water the plants" }] } }] };
  }
  return { text: "ok" };
}

/** The rituals store's files (the database and its write-ahead log), as the daemon names them. */
const RITUAL_FILES = ["rituals.sqlite", "rituals.sqlite-wal"];

/**
 * Makes the commitment the delete row removes: on a scratch installation, one turn in which the
 * model saves it; the daemon is stopped and its rituals store is returned, to be put in each
 * installation's data dir before its daemon starts. So no row sees the turn (no memory thread, no
 * recent turn), only the commitment.
 */
async function makeCommitment(m: ScriptedModel): Promise<{ files: Array<[string, Buffer]>; commitmentId: string }> {
  const scratch = new Installation({ settings: localModelSettings(m.baseUrl) });
  installs.push(scratch);
  const d = await scratch.start();
  const main = await d.openMain();
  try {
    await main.turn(COMMITMENT_ASK, { threadId: crypto.randomUUID() });
  } finally {
    await main.close();
  }
  const view = await d.api<{ commitments: Array<{ id: string; text: string }> }>("GET", "/rituals");
  const saved = view.status === 200 ? view.body.commitments : [];
  if (saved.length !== 1 || saved[0]!.text !== "water the plants") throw new Error(`the commitment turn did not save exactly one commitment (${view.status})`);
  await scratch.stop();
  const files = RITUAL_FILES.filter((f) => existsSync(join(scratch.dataDir, f))).map((f): [string, Buffer] => [f, readFileSync(join(scratch.dataDir, f))]);
  return { files, commitmentId: saved[0]!.id };
}

async function recordAll(inst: Installation, good: GoodAnswers, commitment: { files: Array<[string, Buffer]>; commitmentId: string }): Promise<{ http: RecordedRow[]; ws: RecordedRow[] }> {
  for (const [f, bytes] of commitment.files) writeFileSync(join(inst.dataDir, f), bytes, { mode: 0o600 });
  const d = await inst.start();
  const { commitmentId } = commitment;
  const made = await d.api<{ ritual: { id: string } }>("POST", "/rituals", { name: "Matrix", times: ["03:00"], enabled: false });
  if (made.status !== 200) throw new Error(`could not make the ritual the delete row removes (${made.status})`);
  const ctx: Context = { d, ritualId: made.body.ritual.id, commitmentId };
  const http = await record(ctx, HTTP_ROWS, false, good);
  const ws = await record(ctx, WS_ROWS, true, good);
  await inst.stop();
  return { http, ws };
}

const describeCase = (cs: Case): string =>
  `token ${cs.token}; origin ${cs.origin === null ? "(none)" : cs.origin === "" ? "(empty)" : cs.origin}; host ${cs.host}${cs.upperCaseNames ? "; names AUTHORIZATION, ORIGIN" : ""}`;

// ── The scenario ──────────────────────────────────────────────────────────────────────────────

let model: ScriptedModel | undefined;
const installs: Installation[] = [];

afterAll(async () => {
  for (const i of installs) await i.dispose();
  await model?.stop();
});

const disabledConnector = (id: string) => ({
  id,
  name: id,
  enabled: false,
  source: "manual",
  transport: { type: "stdio", command: "/no/such/program", args: [], env: {} },
  tools: {},
});
const CONNECTORS = { version: 1, connectors: [disabledConnector(SEEDED), disabledConnector(DOOMED), disabledConnector(SPARE)] };

interface Recorded {
  http: RecordedRow[];
  ws: RecordedRow[];
}

/** Per row, only the cells where `off` differs from `on` (rows without a difference are left out). */
function differences(on: RecordedRow[], off: RecordedRow[]): RecordedRow[] {
  return off.flatMap((r, i) => {
    const base = on[i]!;
    if (base.row !== r.row) throw new Error(`rows out of step: ${base.row} / ${r.row}`);
    const cells = Object.fromEntries(Object.entries(r.cells).filter(([k, v]) => base.cells[k] !== v));
    return Object.keys(cells).length > 0 ? [{ ...r, cells }] : [];
  });
}

let on: Recorded;
let off: Recorded;
let matrix: {
  cases: Record<CaseSet, Record<string, string>>;
  everythingOn: Recorded;
  /** The same rows and cases with everything off, recorded as the cells that differ from everything on. */
  everythingOffWhereItDiffers: Recorded;
};
const goodOn: GoodAnswers = new Map();
const goodOff: GoodAnswers = new Map();

beforeAll(async () => {
  model = new ScriptedModel(brain);
  const commitment = await makeCommitment(model);
  // Everything on: voice enabled, external agents (the /bridge path) on.
  const onInst = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }), connectors: CONNECTORS, env: { AGENTIC_EXTERNAL_AGENTS: "1" } });
  installs.push(onInst);
  on = await recordAll(onInst, goodOn, commitment);
  // Everything off: voice disabled, no external agents. A router must not drop routes with them.
  const offInst = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: false } }), connectors: CONNECTORS });
  installs.push(offInst);
  off = await recordAll(offInst, goodOff, commitment);
  matrix = {
    cases: Object.fromEntries(
      Object.entries(CASES).map(([set, cases]) => [set, Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, describeCase(v)]))]),
    ) as Record<CaseSet, Record<string, string>>,
    everythingOn: on,
    everythingOffWhereItDiffers: { http: differences(on.http, off.http), ws: differences(on.ws, off.ws) },
  };
}, 600_000);

test("access matrix: every row, every case, both daemon configurations (snapshot)", () => {
  for (const config of [on, off]) {
    expect(config.http).toHaveLength(HTTP_ROWS.length);
    expect(config.ws).toHaveLength(WS_ROWS.length);
  }
  expectSnapshot("access-matrix-full", matrix);
});

test("access matrix rows: every name is used once per row list", () => {
  for (const [rows, ws] of [[HTTP_ROWS, false], [WS_ROWS, true]] as const) {
    const names = rows.map((r) => rowName(r, ws));
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  }
});

test("access matrix control: a body of exactly a route's limit is valid JSON of that size, read and refused by validation", () => {
  const wrong: string[] = [];
  for (const [m, p, n, head] of [...AT_LIMIT, ...MORE_AT_LIMIT]) {
    const b = sized(n, head);
    if (Buffer.byteLength(b) !== n) wrong.push(`${m} ${p}: ${Buffer.byteLength(b)} bytes, not ${n}`);
    JSON.parse(b);
    for (const [config, good] of [["everything on", goodOn], ["everything off", goodOff]] as const) {
      const a = good.get(`${m} ${p} (${n} bytes, the limit)`)!;
      if (a.status !== 400) wrong.push(`${config}: ${m} ${p} at the limit: ${answerText(a)}`);
    }
  }
  expect(wrong).toEqual([]);
});

const answerText = (a: Answer): string => `${a.status} ${a.body}`;

test("access matrix control: on every real route the good case is the route's answer, not the surface's fallback", () => {
  const wrong: string[] = [];
  for (const [config, good] of [["everything on", goodOn], ["everything off", goodOff]] as const) {
    // A surface's fallback: what its unknown paths answer the good case (any method).
    const fallback = new Map<string, Set<string>>();
    for (const r of SURFACE_ROWS.filter((x) => x.kind === "unknown path")) {
      const s = surfaceOf(r.path);
      fallback.set(s, new Set([...(fallback.get(s) ?? []), answerText(good.get(rowName(r, false))!)]));
    }
    for (const r of ROUTES) {
      const name = rowName(r, false);
      if (name in EXISTENCE_NOT_PROVABLE) continue;
      const a = good.get(name)!;
      const fb = fallback.get(surfaceOf(r.route)) ?? new Set();
      if (a.status === 401 || a.status === 403 || a.status === 405 || fb.has(answerText(a))) wrong.push(`${config}: ${name}: ${answerText(a)}`);
    }
  }
  expect(wrong).toEqual([]);
});

/**
 * Floors for the row lists, so a bug in a generator cannot drop rows unseen when the snapshot is
 * written again. The numbers are today's counts; a list may grow, never shrink below them.
 */
const ROW_FLOORS: Array<[string, Row[], number]> = [
  ["route rows", ROUTES, 38],
  ["wrong-method rows", wrongMethodRows(), 189],
  ["body-not-JSON rows", BODY_READ_ROWS, 25],
  ["over-the-limit rows", LIMIT_ROWS, 16],
  ["websocket rows", WS_ROWS, 12],
  ["all HTTP rows", HTTP_ROWS, 401],
];

test("access matrix control: every generated row list holds at least today's rows", () => {
  const short = ROW_FLOORS.filter(([, rows, floor]) => rows.length < floor).map(([what, rows, floor]) => `${what}: ${rows.length}, fewer than ${floor}`);
  expect(short).toEqual([]);
});
