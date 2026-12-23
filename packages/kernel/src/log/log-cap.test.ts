import { afterEach, expect, test } from "bun:test";
import { appendFileSync, closeSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _clearRegisteredSecrets, DEFAULT_MAX_LOG_BYTES, fdIsFile, KEPT_LOGS, LogCap, redact, REDACTED, registerSecret } from "../index.js";
import { copyToNewFile, emptyLog } from "./log-cap.js";

const dirs: string[] = [];
const fds: number[] = [];
afterEach(() => {
  for (const fd of fds.splice(0)) closeSync(fd);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  _clearRegisteredSecrets();
});
function logFile(): string {
  const d = mkdtempSync(join(tmpdir(), "kernel-log-cap-"));
  dirs.push(d);
  return join(d, "daemon.log");
}
const fakeSecret = (): string => `fake-${"q".repeat(14)}-${"7".repeat(8)}`;

test("the defaults: a 10 MB cap and five kept parts", () => {
  expect(DEFAULT_MAX_LOG_BYTES).toBe(10 * 1024 * 1024);
  expect(KEPT_LOGS).toBe(5);
});

test("the live file stays within the cap and the cut content is kept owner-only in .1", () => {
  const file = logFile();
  const cap = new LogCap(file, { maxBytes: 500, checkEveryBytes: 50 });
  for (let i = 0; i < 40; i++) {
    const line = `line ${i} ${"x".repeat(30)}\n`;
    appendFileSync(file, line);
    cap.wrote(Buffer.byteLength(line));
    expect(statSync(file).size).toBeLessThanOrEqual(500 + 50 + line.length);
  }
  expect(readFileSync(`${file}.1`).length).toBeGreaterThan(500);
  expect(statSync(`${file}.1`).mode & 0o777).toBe(0o600);
});

test("many cuts keep at most KEPT_LOGS parts, newest in .1", () => {
  const file = logFile();
  for (let run = 1; run <= KEPT_LOGS + 3; run++) {
    appendFileSync(file, `run ${run} ${"y".repeat(60)}\n`);
    new LogCap(file, { maxBytes: 40, checkEveryBytes: 1, maxKeptBytes: 1_000_000 }).wrote(1);
  }
  const parts = readdirSync(join(file, "..")).filter((n) => n !== "daemon.log").sort();
  expect(parts).toEqual(Array.from({ length: KEPT_LOGS }, (_, i) => `daemon.log.${i + 1}`));
  expect(readFileSync(`${file}.1`, "utf8")).toStartWith(`run ${KEPT_LOGS + 3} `);
  expect(readFileSync(`${file}.${KEPT_LOGS}`, "utf8")).toStartWith("run 4 ");
});

test("through an open append handle: redacted lines are what reaches the file and its kept parts", () => {
  const file = logFile();
  const secret = fakeSecret();
  registerSecret(secret);
  const fd = openSync(file, "a", 0o600);
  fds.push(fd);
  expect(fdIsFile(fd, file)).toBe(true);
  const cap = new LogCap(file, { maxBytes: 200, checkEveryBytes: 1, fd });
  for (let i = 0; i < 20; i++) {
    const line = `${redact(`entry ${i} token=${secret}`)}\n`;
    writeSync(fd, line);
    cap.wrote(Buffer.byteLength(line));
  }
  const all = [file, `${file}.1`].map((p) => readFileSync(p, "utf8")).join("");
  expect(all).not.toContain(secret);
  expect(all).toContain(REDACTED);
  expect(statSync(file).size).toBeLessThanOrEqual(200 + 64);
});

test("a link planted at the kept part is replaced, never written through", () => {
  const file = logFile();
  const victim = join(file, "..", "victim.txt");
  writeFileSync(file, "log line\n");
  writeFileSync(victim, "untouched");
  symlinkSync(victim, `${file}.1`);
  copyToNewFile(file, `${file}.1`);
  expect(readFileSync(victim, "utf8")).toBe("untouched");
  expect(lstatSync(`${file}.1`).isFile()).toBe(true);
  expect(readFileSync(`${file}.1`, "utf8")).toBe("log line\n");
});

test("a link swapped in at the log's path is not what gets emptied when the handle is open", () => {
  const file = logFile();
  const victim = join(file, "..", "victim.txt");
  writeFileSync(file, "log line\n");
  writeFileSync(victim, "untouched");
  const fd = openSync(file, "a", 0o600);
  fds.push(fd);
  renameSync(file, `${file}.moved`);
  symlinkSync(victim, file);
  emptyLog(file, fd);
  expect(readFileSync(victim, "utf8")).toBe("untouched");
  expect(statSync(`${file}.moved`).size).toBe(0);
});
