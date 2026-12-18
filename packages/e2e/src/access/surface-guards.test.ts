/**
 * The Host and Origin guards of every surface, and paths outside every route, on the real daemon
 * (its own process, as the app starts it, with external agents and voice on).
 *
 * Per HTTP prefix of the route table: a request with the right token and a Host other than the
 * loopback one is refused (also one that only looks like it), and so is one with the right token
 * from a foreign Origin or one that only looks like an allowed Origin; the allowed Origins pass and
 * are reflected. The CORS preflight needs no token and lists the methods the table has for the
 * prefix, and its allowed methods and headers are pinned exactly. Per socket path: an upgrade with the right token and an Origin it must not have is
 * refused, a look-alike Origin too, and the main and voice sockets open from each allowed Origin;
 * a Host other than the loopback one is refused before the token. The dev server's Origin passes
 * only a dev daemon, so this one (started as the app starts it) refuses it.
 * An unknown path and a path with dot segments, with the right token, are answered by a gate or
 * a fallback, never by a route's handler; an upgrade on an unknown path is refused, never the main socket.
 *
 * Requests whose Host or Origin must be exact go over a raw TCP socket, so the header is exactly
 * the one written here (an empty Origin included).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HTTP_ROUTES, type HttpMethod, type Route } from "@agentic/contracts";
import { ALLOWED_ORIGIN, FOREIGN_ORIGIN, Installation, localModelSettings, type Daemon } from "../safety-net/harness.js";
import { ScriptedModel } from "../safety-net/scripted-model.js";

const FORBIDDEN_HOST = "403 forbidden host";
/** Per HTTP prefix of the table: what a foreign Origin gets with the right token. */
const ORIGIN_REFUSAL: Record<string, string> = {
  "/commitments": "403 Forbidden origin",
  "/connectors": '403 {"error":"forbidden_origin"}',
  "/memory": "403 Forbidden origin",
  "/proactive": "403 Forbidden origin",
  "/rituals": "403 Forbidden origin",
  "/settings": "403 Forbidden origin",
};
const SOCKET_ORIGIN_REFUSAL = "403 Forbidden origin";
/** Per HTTP prefix of the table: the preflight's allowed methods and headers, exactly as answered. */
const PREFLIGHT: Record<string, { methods: string; headers: string }> = {
  "/commitments": { methods: "GET, POST, OPTIONS", headers: "authorization, content-type" },
  "/connectors": { methods: "GET, POST, PATCH, DELETE, OPTIONS", headers: "authorization, content-type" },
  "/memory": { methods: "GET, POST, OPTIONS", headers: "authorization, content-type" },
  "/proactive": { methods: "GET, POST, OPTIONS", headers: "authorization, content-type" },
  "/rituals": { methods: "GET, POST, OPTIONS", headers: "authorization, content-type" },
  "/settings": { methods: "GET, PUT, POST, OPTIONS", headers: "authorization, content-type, if-match" },
};
/** The Origins the packaged overlay is served from: exactly these pass the Origin gate. */
const ALLOWED_ORIGINS = ["tauri://localhost", "http://tauri.localhost"];
/** Origins that look like an allowed one and are not (the empty one is a header with no value), and the dev server's, which only a dev daemon takes. */
const LOOK_ALIKE_ORIGINS = ["tauri://localhost.evil.example", "http://localhost:14200", "http://tauri.localhost:80", "tauri://localhost/", "TAURI://LOCALHOST", "null", "", "http://localhost:1420"];

const prefixOf = (path: string): string => `/${path.split("/")[1] ?? ""}`;
const tokenRoutes = HTTP_ROUTES.filter((r) => r.auth === "token");
/** One route per HTTP prefix: its first GET, else its first route. */
const probes: Route[] = [...new Set(tokenRoutes.map((r) => prefixOf(r.path)))].sort().map((prefix) => {
  const routes = tokenRoutes.filter((r) => prefixOf(r.path) === prefix);
  return routes.find((r) => r.method === "GET") ?? routes[0]!;
});
const probePath = (r: Route): string => r.path.replace(/:[a-z]+/g, crypto.randomUUID());

// ── One request over a raw socket ─────────────────────────────────────────────────────────────

const CRLF = "\r\n";

interface RawAnswer {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body: string;
}
const text = (a: RawAnswer): string => `${a.status} ${a.body}`;
/** The CORS headers of an answer, whole: an added one is a wider policy. */
const corsOf = (a: RawAnswer): Record<string, string> =>
  Object.fromEntries(Object.entries(a.headers).filter(([k]) => k.startsWith("access-control-") || k === "vary"));

/**
 * Sends one HTTP/1.1 request exactly as written and reads the answer: to its Content-Length, to
 * the end of its head when it is a 101, or to the end of the connection. `connection: close` is added unless a Connection header is given.
 */
function rawExchange(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<RawAnswer> {
  const hasConnection = Object.keys(headers).some((k) => k.toLowerCase() === "connection");
  const lines = [`${method} ${path} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), ...(hasConnection ? [] : ["connection: close"])];
  if (body !== undefined) lines.push("content-type: application/json", `content-length: ${Buffer.byteLength(body)}`);
  const request = lines.join(CRLF) + CRLF + CRLF + (body ?? "");
  return new Promise<RawAnswer>((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    let sock: { end(): void } | undefined;
    const parse = (): RawAnswer | undefined => {
      const end = buf.indexOf(CRLF + CRLF);
      if (end < 0) return undefined;
      const [statusLine, ...headerLines] = buf.subarray(0, end).toString("latin1").split(CRLF);
      const head: Record<string, string> = {};
      for (const line of headerLines) {
        const colon = line.indexOf(":");
        head[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      return { status: Number(statusLine?.split(" ")[1]), headers: head, body: buf.subarray(end + 4).toString("utf8") };
    };
    const finish = (err: Error | undefined, answer?: RawAnswer): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock?.end();
      if (err) return reject(err);
      if (!answer) return reject(new Error(`no answer to ${method} ${path}`));
      resolve(answer);
    };
    const timer = setTimeout(() => finish(new Error(`no answer to ${method} ${path} in 10 s`)), 10_000);
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(s) {
          sock = s;
          if (settled) s.end();
          else s.write(request);
        },
        data(_s, chunk) {
          buf = Buffer.concat([buf, chunk]);
          const a = parse();
          const length = a?.headers["content-length"];
          // A socket that upgraded (101) has no end to read to.
          if (a && (a.status === 101 || (length !== undefined && Buffer.byteLength(a.body) >= Number(length)))) finish(undefined, a);
        },
        close() {
          finish(undefined, parse());
        },
        error(_s, e) {
          finish(e);
        },
      },
    }).catch((e: unknown) => finish(e instanceof Error ? e : new Error(String(e))));
  });
}

/** One request over a raw socket: its status and body. */
async function rawRequest(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<string> {
  return text(await rawExchange(port, method, path, headers, body));
}

/** A WebSocket upgrade request with the right token over a raw socket, Origin exactly as given (null: none). */
async function rawUpgrade(d: Daemon, path: string, origin: string | null, protocol = d.token, host = `127.0.0.1:${d.port}`): Promise<string> {
  return rawRequest(d.port, "GET", path, {
    host,
    upgrade: "websocket",
    connection: "Upgrade",
    "sec-websocket-key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
    "sec-websocket-version": "13",
    "sec-websocket-protocol": protocol,
    ...(origin !== null ? { origin } : {}),
  });
}

/** A WebSocket upgrade request that is refused: its status and body. */
async function upgradeAnswer(d: Daemon, path: string, origin: string | null): Promise<string> {
  const res = await fetch(d.url(path), {
    headers: {
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Key": Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64"),
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Protocol": d.token,
      ...(origin !== null ? { Origin: origin } : {}),
    },
  });
  return `${res.status} ${await res.text()}`;
}

// ── The daemon ────────────────────────────────────────────────────────────────────────────────

let model: ScriptedModel | undefined;
let inst: Installation | undefined;
let d: Daemon;

beforeAll(async () => {
  model = new ScriptedModel(() => ({ text: "ok" }));
  inst = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }), env: { AGENTIC_EXTERNAL_AGENTS: "1" } });
  d = await inst.start();
}, 30_000);

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

/** The right token and the overlay's Origin, with `host` as the Host header. */
function ask(r: Route, host: string): Promise<string> {
  const body = r.method === "GET" || r.method === "DELETE" ? undefined : "{}";
  return rawRequest(d.port, r.method, probePath(r), { host, authorization: `Bearer ${d.token}`, origin: ALLOWED_ORIGIN }, body);
}

describe("the Host guard and the Origin gate, per HTTP prefix of the route table", () => {
  test("the table's HTTP prefixes are the ones listed here", () => {
    expect(probes.map((r) => prefixOf(r.path))).toEqual(Object.keys(ORIGIN_REFUSAL).sort());
    expect(Object.keys(PREFLIGHT).sort()).toEqual(Object.keys(ORIGIN_REFUSAL).sort());
  });

  for (const r of probes) {
    const prefix = prefixOf(r.path);
    test(`${prefix}: a foreign Host is refused, the loopback Host is not (${r.method} ${r.path})`, async () => {
      const loopback = await ask(r, `127.0.0.1:${d.port}`);
      expect(loopback.slice(0, 4)).not.toBe("403 ");
      expect(await ask(r, `evil.example:${d.port}`)).toBe(FORBIDDEN_HOST);
      expect(await ask(r, "evil.example")).toBe(FORBIDDEN_HOST);
      expect(await ask(r, `127.0.0.1:${d.port === 65535 ? d.port - 1 : d.port + 1}`)).toBe(FORBIDDEN_HOST);
    });

    test(`${prefix}: a foreign Origin is refused with the right token (${r.method} ${r.path})`, async () => {
      const body = r.method === "GET" || r.method === "DELETE" ? {} : { json: {} };
      const res = await d.request(r.method, probePath(r), { origin: FOREIGN_ORIGIN, ...body });
      expect(`${res.status} ${await res.text()}`).toBe(ORIGIN_REFUSAL[prefix]!);
    });

    test(`${prefix}: an Origin that looks like an allowed one is refused; the allowed ones pass and are reflected`, async () => {
      const withOrigin = (origin: string): Promise<RawAnswer> => {
        const body = r.method === "GET" || r.method === "DELETE" ? undefined : "{}";
        return rawExchange(d.port, r.method, probePath(r), { host: `127.0.0.1:${d.port}`, authorization: `Bearer ${d.token}`, origin }, body);
      };
      for (const origin of LOOK_ALIKE_ORIGINS) {
        const a = await withOrigin(origin);
        expect({ origin, answer: text(a), cors: a.headers["access-control-allow-origin"] }).toEqual({ origin, answer: ORIGIN_REFUSAL[prefix]!, cors: undefined });
      }
      for (const origin of ALLOWED_ORIGINS) {
        const a = await withOrigin(origin);
        expect({ origin, refused: [401, 403].includes(a.status), cors: a.headers["access-control-allow-origin"] }).toEqual({ origin, refused: false, cors: origin });
        expect(corsOf(a)).toEqual({ "access-control-allow-origin": origin, vary: "Origin" });
      }
    });

    test(`${prefix}: a Host that looks like the loopback one (or is empty) is refused; localhost with the bound port is not`, async () => {
      const other = d.port === 65535 ? d.port - 1 : d.port + 1;
      for (const host of [`localhost:${other}`, `LOCALHOST:${d.port}`, `localhost.evil.example:${d.port}`, `127.0.0.1.evil.example:${d.port}`, "127.0.0.1", "localhost"]) {
        expect({ host, answer: await ask(r, host) }).toEqual({ host, answer: FORBIDDEN_HOST });
      }
      // An empty Host: no URL can be built from it, and the Host guard refuses it.
      expect(await ask(r, "")).toBe(FORBIDDEN_HOST);
      const localhost = await ask(r, `localhost:${d.port}`);
      expect([401, 403].map(String)).not.toContain(localhost.split(" ")[0]);
    });

    test(`${prefix}: the preflight needs no token, reflects an allowed Origin and lists the table's methods`, async () => {
      const methods = new Set(HTTP_ROUTES.filter((x) => prefixOf(x.path) === prefix).map((x) => x.method as HttpMethod));
      const ok = await rawExchange(d.port, "OPTIONS", probePath(r), { host: `127.0.0.1:${d.port}`, origin: ALLOWED_ORIGIN });
      expect(ok.status).toBe(204);
      expect(ok.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
      const allowHeaders = (ok.headers["access-control-allow-headers"] ?? "").split(",").map((h) => h.trim().toLowerCase());
      expect(allowHeaders).toEqual(expect.arrayContaining(prefix === "/settings" ? ["authorization", "if-match"] : ["authorization"]));
      const allowMethods = (ok.headers["access-control-allow-methods"] ?? "").split(",").map((m) => m.trim());
      expect(allowMethods).toEqual(expect.arrayContaining([...methods, "OPTIONS"]));
      expect({ methods: ok.headers["access-control-allow-methods"], headers: ok.headers["access-control-allow-headers"] }).toEqual(PREFLIGHT[prefix]!);
      expect(corsOf(ok)).toEqual({
        "access-control-allow-origin": ALLOWED_ORIGIN,
        "access-control-allow-methods": PREFLIGHT[prefix]!.methods,
        "access-control-allow-headers": PREFLIGHT[prefix]!.headers,
        "access-control-max-age": "600",
        vary: "Origin",
      });

      const foreign = await rawExchange(d.port, "OPTIONS", probePath(r), { host: `127.0.0.1:${d.port}`, origin: FOREIGN_ORIGIN });
      expect(text(foreign)).toBe(ORIGIN_REFUSAL[prefix]!);
      expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
    });
  }
});

describe("the Origin rule of every socket path", () => {
  for (const r of HTTP_ROUTES.filter((x) => x.auth === "socket" || x.auth === "socket-local")) {
    test(`${r.path}: the right token with an Origin it must not have is refused`, async () => {
      // socket: an allowlisted Origin only; socket-local: no Origin at all.
      const bad = r.auth === "socket" ? [FOREIGN_ORIGIN, null] : [ALLOWED_ORIGIN, FOREIGN_ORIGIN];
      for (const origin of bad) expect(await upgradeAnswer(d, r.path, origin)).toBe(SOCKET_ORIGIN_REFUSAL);
    });

    test(`${r.path}: a Host other than the loopback one with the bound port is refused before the token`, async () => {
      const origin = r.auth === "socket" ? ALLOWED_ORIGIN : null;
      const other = d.port === 65535 ? d.port - 1 : d.port + 1;
      for (const host of ["evil.example", `127.0.0.1:${other}`, `localhost.evil.example:${d.port}`, ""]) {
        expect({ host, answer: await rawUpgrade(d, r.path, origin, d.token, host) }).toEqual({ host, answer: FORBIDDEN_HOST });
        expect({ host, answer: await rawUpgrade(d, r.path, origin, "wrong", host) }).toEqual({ host, answer: FORBIDDEN_HOST });
      }
      expect(await rawUpgrade(d, r.path, origin, d.token, `localhost:${d.port}`)).not.toBe(FORBIDDEN_HOST);
    });

    test(`${r.path}: an Origin that looks like an allowed one is refused${r.auth === "socket" ? "; the allowed ones open" : ""}`, async () => {
      for (const origin of LOOK_ALIKE_ORIGINS) expect({ origin, answer: await rawUpgrade(d, r.path, origin) }).toEqual({ origin, answer: SOCKET_ORIGIN_REFUSAL });
      if (r.auth !== "socket") return;
      for (const origin of ALLOWED_ORIGINS) expect({ origin, answer: await d.upgrade(r.path, d.token, origin) }).toEqual({ origin, answer: "101" });
    });
  }
});

describe("paths outside every route, with the right token", () => {
  const ok = (path: string): Promise<string> =>
    rawRequest(d.port, "GET", path, { host: `127.0.0.1:${d.port}`, authorization: `Bearer ${d.token}`, origin: ALLOWED_ORIGIN });

  test("an unknown path is refused by the socket gate (a plain request carries no subprotocol)", async () => {
    expect(await ok("/no-such-surface")).toBe("401 Unauthorized");
  });

  test("an upgrade on an unknown path is refused, never the main socket", async () => {
    for (const path of ["/no-such-surface", "/voice/", "/bridge/x", "//"]) {
      expect({ path, answer: await rawUpgrade(d, path, ALLOWED_ORIGIN) }).toEqual({ path, answer: "404 Not found" });
    }
  });

  test("dot segments that climb out of a surface are not a way past the gates", async () => {
    expect(await ok("/settings/../../no-such-surface")).toBe("401 Unauthorized");
    expect(await ok("/connectors/../../../etc/passwd")).toBe("401 Unauthorized");
    expect(await ok("/connectors/..%2F..%2Fsettings")).toBe('404 {"error":"not_found"}');
  });
});
