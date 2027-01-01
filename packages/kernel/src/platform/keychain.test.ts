import { afterEach, expect, test } from "bun:test";
import { keychainFind, keychainInteractive, keychainRemove } from "./keychain.js";

type Callable = (...args: unknown[]) => unknown;
const bun = Bun as unknown as Record<string, Callable>;
const real = { spawn: bun.spawn, spawnSync: bun.spawnSync };
afterEach(() => {
  bun.spawn = real.spawn as Callable;
  bun.spawnSync = real.spawnSync as Callable;
});

const calls: { argv: unknown; opts: Record<string, unknown> }[] = [];
function record(name: "spawn" | "spawnSync", result: (opts: Record<string, unknown>) => unknown): void {
  calls.length = 0;
  bun[name] = (argv: unknown, opts: unknown) => {
    const o = opts as Record<string, unknown>;
    calls.push({ argv, opts: o });
    return result(o);
  };
}

const service = ["svc", Date.now()].join("-");
const account = ["acct", Math.random().toString(36).slice(2)].join("-");

test("keychainFind runs find-generic-password synchronously with stderr piped, and returns Bun's result", () => {
  const canned = { exitCode: 44, stdout: Buffer.from(""), stderr: Buffer.from("not found") };
  record("spawnSync", () => canned);
  expect(keychainFind(service, account)).toBe(canned as never);
  expect(calls).toEqual([
    { argv: ["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, "-w"], opts: { stderr: "pipe" } },
  ]);
});

test("keychainFind throws Bun's own error when the tool cannot start", () => {
  record("spawnSync", () => {
    throw new Error("ENOENT stand-in");
  });
  expect(() => keychainFind(service, account)).toThrow("ENOENT stand-in");
});

test("keychainInteractive sends the commands on stdin only, ignores output, sets the timeout, resolves to the exit code", async () => {
  const commands = new TextEncoder().encode(`line ${account}\n`);
  record("spawn", () => ({ exited: Promise.resolve(7) }));
  expect(await keychainInteractive(commands, 1234)).toBe(7);
  expect(calls).toHaveLength(1);
  const { argv, opts } = calls[0]!;
  expect(argv).toEqual(["/usr/bin/security", "-i"]);
  expect(Object.keys(opts).sort()).toEqual(["stderr", "stdin", "stdout", "timeout"]);
  expect([opts.stdout, opts.stderr, opts.timeout]).toEqual(["ignore", "ignore", 1234]);
  const sent = new Uint8Array(await new Response(opts.stdin as ReadableStream).arrayBuffer());
  expect(sent).toEqual(commands);
});

test("keychainInteractive rejects when the tool cannot start", async () => {
  record("spawn", () => {
    throw new Error("ENOENT stand-in");
  });
  await expect(keychainInteractive(new Uint8Array([1]), 10)).rejects.toThrow("ENOENT stand-in");
});

test("keychainRemove runs delete-generic-password with output ignored and resolves to the exit code", async () => {
  record("spawn", () => ({ exited: Promise.resolve(44) }));
  expect(await keychainRemove(service, account)).toBe(44);
  expect(calls).toEqual([
    { argv: ["/usr/bin/security", "delete-generic-password", "-s", service, "-a", account], opts: { stdout: "ignore", stderr: "ignore" } },
  ]);
});

test("keychainRemove stops the tool after the time it is given", async () => {
  record("spawn", () => ({ exited: Promise.resolve(0) }));
  await keychainRemove(service, account, 1234);
  expect(calls[0]?.opts).toMatchObject({ timeout: 1234 });
});

test("the doors look Bun.spawn / Bun.spawnSync up at each call", async () => {
  record("spawnSync", () => ({ exitCode: 0 }));
  keychainFind(service, account);
  record("spawn", () => ({ exited: Promise.resolve(0) }));
  await keychainRemove(service, account);
  expect(calls).toHaveLength(1);
});
