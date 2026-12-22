import { chmodSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const FAKE = resolve(import.meta.dir, "fake-claude.ts");

export function fakeClaudeBinary(dir: string): string {
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
  chmodSync(bin, 0o755);
  return bin;
}
