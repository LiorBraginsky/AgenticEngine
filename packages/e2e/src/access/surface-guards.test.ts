/**
 * The Host and Origin guards of every surface, and paths outside every route, on the real daemon
 * (its own process, as the app starts it, with external agents and voice on).
 *
 * Per HTTP prefix of the route table: a request with the right token and a Host other than the
 * loopback one is refused, and so is one with the right token from a foreign Origin. Per socket
 * path: an upgrade with the right token and an Origin it must not have is refused. An unknown path
 * and a path with dot segments, with the right token, are answered by a gate or a fallback, never
 * by a route's handler.
 *
 * Requests whose Host matters go over a raw TCP socket, so the Host header is exactly the one
 * written here.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HTTP_ROUTES, type Route } from "@agentic/contracts";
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

/** Sends one HTTP/1.1 request exactly as written (Connection: close) and reads the answer to the end. */
function rawRequest(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<string> {
  const lines = [`${method} ${path} HTTP/1.1`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "connection: close"];
  if (body !== undefined) lines.push("content-type: application/json", `content-length: ${Buffer.byteLength(body)}`);
  const request = lines.join(CRLF) + CRLF + CRLF + (body ?? "");
  return new Promise<string>((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    const finish = (err: Error | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) return reject(err);
      const text = buf.toString("utf8");
      const end = text.indexOf(CRLF + CRLF);
      if (end < 0) return reject(new Error(`no answer to ${method} ${path}`));
      const status = text.slice(0, end).split(CRLF)[0]?.split(" ")[1];
      resolve(`${status} ${text.slice(end + 4)}`);
    };
    const timer = setTimeout(() => finish(new Error(`no answer to ${method} ${path} in 10 s`)), 10_000);
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(s) {
          s.write(request);
        },
        data(_s, chunk) {
          buf = Buffer.concat([buf, chunk]);
        },
        close() {
          finish(undefined);
        },
        error(_s, e) {
          finish(e);
        },
      },
    }).catch((e: unknown) => finish(e instanceof Error ? e : new Error(String(e))));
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
  }
});

describe("the Origin rule of every socket path", () => {
  for (const r of HTTP_ROUTES.filter((x) => x.auth === "socket" || x.auth === "socket-local")) {
    test(`${r.path}: the right token with an Origin it must not have is refused`, async () => {
      // socket: an allowlisted Origin only; socket-local: no Origin at all.
      const bad = r.auth === "socket" ? [FOREIGN_ORIGIN, null] : [ALLOWED_ORIGIN, FOREIGN_ORIGIN];
      for (const origin of bad) expect(await upgradeAnswer(d, r.path, origin)).toBe(SOCKET_ORIGIN_REFUSAL);
    });
  }
});

describe("paths outside every route, with the right token", () => {
  const ok = (path: string): Promise<string> =>
    rawRequest(d.port, "GET", path, { host: `127.0.0.1:${d.port}`, authorization: `Bearer ${d.token}`, origin: ALLOWED_ORIGIN });

  test("an unknown path is refused by the socket gate (a plain request carries no subprotocol)", async () => {
    expect(await ok("/no-such-surface")).toBe("401 Unauthorized");
  });

  test("dot segments that climb out of a surface are not a way past the gates", async () => {
    expect(await ok("/settings/../../no-such-surface")).toBe("401 Unauthorized");
    expect(await ok("/connectors/../../../etc/passwd")).toBe("401 Unauthorized");
    expect(await ok("/connectors/..%2F..%2Fsettings")).toBe('404 {"error":"not_found"}');
  });
});
