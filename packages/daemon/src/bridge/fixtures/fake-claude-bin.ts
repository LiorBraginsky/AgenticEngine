import { chmodSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const FAKE = resolve(import.meta.dir, "fake-claude.ts");

/** Writes an executable `claude` into dir that runs the fake with this bun (tests only). */
export function fakeClaudeBinary(dir: string): string {
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(bin, 0o755);
  return bin;
}
