import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineSplitter } from "./stdio.js";

function collect(opts?: Parameters<typeof lineSplitter>[1]): { feed: (c: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { feed: lineSplitter((l) => lines.push(l), opts), lines };
}

test("a line split across chunks and several lines in one chunk come out whole and in order", () => {
  const { feed, lines } = collect();
  feed('{"a":');
  expect(lines).toEqual([]);
  feed('1}\n{"b":2}\n{"c"');
  feed(":3}\n");
  expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("lines are trimmed (CRLF too) and empty lines are skipped", () => {
  const { feed, lines } = collect();
  feed("  x \r\n\n\r\n   \ny\r\n");
  expect(lines).toEqual(["x", "y"]);
});

test("text after the last newline waits for the next chunk", () => {
  const { feed, lines } = collect();
  feed("a\nb");
  expect(lines).toEqual(["a"]);
  feed("\n");
  expect(lines).toEqual(["a", "b"]);
});

test("after-split cap drops only the unfinished rest once it is over the cap", () => {
  const { feed, lines } = collect({ maxPending: 5, capCheck: "after-split" });
  feed("ok\n123456");
  expect(lines).toEqual(["ok"]);
  feed("7\nnext\n");
  expect(lines).toEqual(["ok", "7", "next"]);
  const b = collect({ maxPending: 5 });
  b.feed("12345");
  b.feed("\n");
  expect(b.lines).toEqual(["12345"]);
});

test("before-split cap drops the whole buffer, complete lines included, when a chunk makes it too long", () => {
  const { feed, lines } = collect({ maxPending: 5, capCheck: "before-split" });
  feed("ab\n");
  expect(lines).toEqual(["ab"]);
  feed("cd\nefgh");
  expect(lines).toEqual(["ab"]);
  feed("x\n");
  expect(lines).toEqual(["ab", "x"]);
});

test("a throwing handler loses its own line only; later lines stay for the next chunk", () => {
  const lines: string[] = [];
  const feed = lineSplitter((l) => {
    if (l === "bad") throw new Error("boom");
    lines.push(l);
  });
  expect(() => feed("a\nbad\nc\n")).toThrow("boom");
  expect(lines).toEqual(["a"]);
  feed("");
  expect(lines).toEqual(["a", "c"]);
});

test("serveStdioLines in a child: lines in, writes out, beforeExit runs at end of input, exit code 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kernel-stdio-"));
  try {
    const script = join(dir, "child.ts");
    writeFileSync(
      script,
      `import { serveStdioLines, writeStdout } from ${JSON.stringify(join(import.meta.dir, "stdio.ts"))};\n` +
        `serveStdioLines((l) => writeStdout("<" + l + ">\\n"), { beforeExit: () => writeStdout("bye\\n") });\n`,
    );
    const child = Bun.spawn([process.execPath, script], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    child.stdin.write("one\r\n\ntw");
    await child.stdin.flush();
    child.stdin.write(Buffer.from([0x6f, 0x20, 0xc3])); // "o " + first byte of "é"
    await child.stdin.flush();
    child.stdin.write(Buffer.from([0xa9, 0x0a]));
    await child.stdin.end();
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    expect(out).toBe("<one>\n<two é>\nbye\n");
    expect(code).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
