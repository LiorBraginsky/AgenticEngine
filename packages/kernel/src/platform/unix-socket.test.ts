import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectUnix, listenUnix, removeSocketFile, type UnixListener } from "./unix-socket.js";

const dirs: string[] = [];
const listeners: UnixListener[] = [];
afterEach(() => {
  for (const l of listeners.splice(0)) l.stop(true);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "kernel-sock-"));
  dirs.push(d);
  return d;
}
const modeOf = (p: string): number => statSync(p).mode & 0o777;

/** A line echo server: each complete "\n" line comes back upper-cased; framing is the test's own. */
function echoServer(path: string): UnixListener {
  const l = listenUnix<{ buf: string }>(
    path,
    {
      open(sock) {
        sock.data = { buf: "" };
      },
      data(sock, chunk) {
        sock.data.buf += chunk.toString();
        let nl: number;
        while ((nl = sock.data.buf.indexOf("\n")) >= 0) {
          sock.write(sock.data.buf.slice(0, nl).toUpperCase() + "\n");
          sock.data.buf = sock.data.buf.slice(nl + 1);
        }
      },
    },
    { mode: 0o600 },
  );
  listeners.push(l);
  return l;
}

/** Sends `parts` as separate writes, each after the previous one was answered or flushed, and collects `want` reply lines. */
async function exchange(path: string, parts: (string | Uint8Array)[], want: number): Promise<string[]> {
  let got = "";
  const { promise, resolve, reject } = Promise.withResolvers<string[]>();
  const sock = await connectUnix(path, {
    data(_s, chunk) {
      got += chunk.toString();
      const lines = got.split("\n").filter(Boolean);
      if (lines.length >= want && got.endsWith("\n")) resolve(lines);
    },
    error(_s, err) {
      reject(err);
    },
  });
  for (const p of parts) {
    sock.write(p);
    sock.flush();
    // Yield to the event loop so each part leaves as its own write.
    await new Promise((r) => setImmediate(r));
  }
  try {
    return await promise;
  } finally {
    sock.end();
  }
}

test("listenUnix makes the socket file with the given mode and an echo round trip works", async () => {
  const d = tempDir();
  const path = join(d, "s.sock");
  echoServer(path);
  expect(statSync(path).isSocket()).toBe(true);
  expect(modeOf(path)).toBe(0o600);
  expect(await exchange(path, ["hello\n"], 1)).toEqual(["HELLO"]);
});

test("a message split across writes and two messages in one write both arrive whole", async () => {
  const d = tempDir();
  const path = join(d, "s.sock");
  echoServer(path);
  expect(await exchange(path, ["ab", "c\nd", "e\nf\ng\n"], 4)).toEqual(["ABC", "DE", "F", "G"]);
});

test("bytes pass through unchanged: a UTF-8 character split across writes arrives whole", async () => {
  const d = tempDir();
  const path = join(d, "s.sock");
  const l = listenUnix<{ parts: Buffer[] }>(
    path,
    {
      open(sock) {
        sock.data = { parts: [] };
      },
      data(sock, chunk) {
        sock.data.parts.push(Buffer.from(chunk));
        const all = Buffer.concat(sock.data.parts);
        if (all.includes(0x0a)) sock.write(all.toString("utf8"));
      },
    },
    { mode: 0o600 },
  );
  listeners.push(l);
  const bytes = Buffer.from("é\n");
  expect(await exchange(path, [bytes.subarray(0, 1), bytes.subarray(1)], 1)).toEqual(["é"]);
});

test("listenUnix replaces a file left at the path", async () => {
  const d = tempDir();
  const path = join(d, "s.sock");
  writeFileSync(path, "stale");
  echoServer(path);
  expect(statSync(path).isSocket()).toBe(true);
  expect(await exchange(path, ["x\n"], 1)).toEqual(["X"]);
});

test("removeSocketFile removes the socket file after stop and is quiet when nothing is there", () => {
  const d = tempDir();
  const path = join(d, "s.sock");
  const l = echoServer(path);
  l.stop(true);
  removeSocketFile(path);
  expect(existsSync(path)).toBe(false);
  removeSocketFile(path);
});

test("connectUnix rejects when nothing listens at the path", async () => {
  const d = tempDir();
  await expect(connectUnix(join(d, "none.sock"), { data() {} })).rejects.toBeDefined();
});
