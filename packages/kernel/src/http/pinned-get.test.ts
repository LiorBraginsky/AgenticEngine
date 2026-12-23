import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:tls";
import { join } from "node:path";
import { pinnedGet, type PinnedGetOptions } from "./pinned-get.js";

const NAME = "pinned.example";
const LOCAL = [{ address: "127.0.0.1", family: 4 }];

let dir: string;
let ca: string;
let server: ReturnType<typeof start>;
const seen: { host: string | null; cookie: string | null; path: string }[] = [];

const start = (key: string, cert: string) =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { key, cert },
    fetch(req) {
      const { pathname, search } = new URL(req.url);
      seen.push({ host: req.headers.get("host"), cookie: req.headers.get("cookie"), path: pathname + search });
      if (pathname === "/moved") return new Response(null, { status: 302, headers: { location: "/next" } });
      if (pathname === "/long") return new Response(endless());
      if (pathname === "/hang") return new Promise<Response>(() => undefined);
      return new Response("0123456789", { headers: { "content-type": "text/plain" } });
    },
  });

function endless(): ReadableStream<Uint8Array> {
  return new ReadableStream({ pull: (out) => out.enqueue(new Uint8Array(1024)) });
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pinned-get-"));
  const made = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k"), "-out", join(dir, "c"), "-days", "2", "-subj", `/CN=${NAME}`, "-addext", `subjectAltName=DNS:${NAME}`]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  ca = readFileSync(join(dir, "c"), "utf8");
  server = start(readFileSync(join(dir, "k"), "utf8"), ca);
});
afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, over: Partial<PinnedGetOptions> = {}, name = NAME) =>
  pinnedGet(new URL(`https://${name}:${server.port}${path}`), { addresses: LOCAL, headers: { accept: "text/plain" }, maxBytes: 10, signal: new AbortController().signal, ca, ...over });

test("connects to the given address, not to what the name leads to, and still checks the name", async () => {
  const reply = await get("/a?b=1");
  expect([reply.status, reply.header("content-type"), new TextDecoder().decode(reply.body), reply.cut]).toStrictEqual([200, "text/plain", "0123456789", false]);
  expect(seen.at(-1)).toStrictEqual({ host: `${NAME}:${server.port}`, cookie: null, path: "/a?b=1" });
  await expect(get("/", {}, "other.example")).rejects.toThrow();
  await expect(get("/", { ca: undefined })).rejects.toThrow();
  await expect(get("/", { addresses: [] })).rejects.toThrow("no address");
});

test("keeps only the beginning of a long reply", async () => {
  const reply = await get("/", { maxBytes: 4 });
  expect([new TextDecoder().decode(reply.body), reply.cut]).toStrictEqual(["0123", true]);
  for (const maxBytes of [1024, 64 * 1024, 100_000]) {
    const long = await get("/long", { maxBytes });
    expect([long.body.length, long.cut]).toStrictEqual([maxBytes, true]);
  }
});

test("a reply that breaks off in the middle is an error, not a short page", async () => {
  const broken = createServer({ key: readFileSync(join(dir, "k")), cert: ca }, (socket) => {
    socket.on("error", () => undefined);
    socket.once("data", () => socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nonly this", () => socket.destroy()));
  });
  await new Promise<void>((ready) => broken.listen(0, "127.0.0.1", ready));
  try {
    const { port } = broken.address() as { port: number };
    await expect(pinnedGet(new URL(`https://${NAME}:${port}/`), { addresses: LOCAL, headers: {}, maxBytes: 1000, signal: new AbortController().signal, ca })).rejects.toThrow();
  } finally {
    broken.close();
  }
});

test("does not follow a redirect by itself", async () => {
  const reply = await get("/moved");
  expect([reply.status, reply.header("location"), seen.at(-1)?.path]).toStrictEqual([302, "/next", "/moved"]);
});

test("a stopped request ends", async () => {
  const stop = new AbortController();
  const waiting = get("/hang", { signal: stop.signal });
  stop.abort();
  await expect(waiting).rejects.toThrow();
});
