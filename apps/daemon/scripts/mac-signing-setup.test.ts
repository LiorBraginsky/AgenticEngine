import "../../../test-setup/require-isolation.js";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../../../scripts/mac-signing-setup.sh");
const OURS = "AgenticEngine Local Signing";
const NEIGHBOUR = "AgenticEngine Local Signing Backup";
const OLDER = "Old AgenticEngine Local Signing";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function openssl(args: string[]): string {
  const proc = Bun.spawnSync(["/usr/bin/openssl", ...args], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return proc.stdout.toString();
}

function certificate(dir: string, name: string): { pem: string; sha1: string } {
  const file = join(dir, `${name}.pem`);
  const config = join(dir, "cert.cnf");
  writeFileSync(config, `[ req ]\ndistinguished_name = dn\nprompt = no\n[ dn ]\nCN = ${name}\n`);
  openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-config", config, "-keyout", join(dir, "key.pem"), "-out", file]);
  const sha1 = openssl(["x509", "-in", file, "-noout", "-fingerprint", "-sha1"]).trim().replace(/.*=/, "").replaceAll(":", "");
  return { pem: readFileSync(file, "utf8"), sha1 };
}

function removeWith(names: readonly string[], { identityStays = false } = {}) {
  if (/\/security\b/.test(readFileSync(SCRIPT, "utf8"))) throw new Error("the script names security by path, so the fake one on PATH would not be used: not running it");
  const root = mkdtempSync(join(tmpdir(), "mac-signing-"));
  dirs.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const certs = names.map((name) => certificate(root, name));
  const listed = join(root, "listed.pem");
  const log = join(root, "security.log");
  writeFileSync(listed, certs.map(({ pem }) => pem).join(""));
  const programs = {
    uname: "echo Darwin",
    security: `echo "$@" >> "${log}"\nif [ "$1" = find-certificate ]; then cat "${listed}"; fi\n${identityStays ? '[ "$1" != delete-identity ]' : "exit 0"}`,
  };
  for (const [name, script] of Object.entries(programs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const proc = Bun.spawnSync(["/bin/bash", SCRIPT, "--remove"], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, TMPDIR: root },
    stdout: "pipe",
    stderr: "pipe",
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { root, code: proc.exitCode, stdout: proc.stdout.toString(), sha1s: certs.map(({ sha1 }) => sha1), changes: calls.filter((call) => !call.startsWith("find-")) };
}

test("--remove deletes our certificate and leaves those whose name only starts or ends with ours", () => {
  const { root, code, sha1s, changes } = removeWith([NEIGHBOUR, OLDER, OURS]);
  const ours = sha1s[2];
  expect(code).toBe(0);
  expect(changes).toEqual([
    expect.stringMatching(new RegExp(`^remove-trusted-cert .*/${ours}\\.pem$`)),
    `delete-identity -Z ${ours} ${root}/Library/Keychains/login.keychain-db`,
  ]);
}, 30_000);

test("when our identity cannot be deleted, --remove deletes only our certificate, by its SHA-1", () => {
  const { root, code, sha1s, changes } = removeWith([NEIGHBOUR, OLDER, OURS], { identityStays: true });
  const ours = sha1s[2];
  const keychain = `${root}/Library/Keychains/login.keychain-db`;
  expect(code).toBe(0);
  expect(changes.slice(1)).toEqual([`delete-identity -Z ${ours} ${keychain}`, `delete-certificate -Z ${ours} ${keychain}`]);
}, 30_000);

test("--remove changes nothing when only other certificates match the search", () => {
  const { code, stdout, changes } = removeWith([NEIGHBOUR, OLDER]);
  expect(code).toBe(0);
  expect(stdout).toContain("Nothing to remove.");
  expect(changes).toEqual([]);
}, 30_000);
