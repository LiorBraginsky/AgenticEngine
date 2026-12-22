import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

test("reports the preload's temporary home", () => {
  const home = process.env.HOME ?? "";
  expect(existsSync(home)).toBe(true);
  console.log(`TEMP_HOME_PROBE ${JSON.stringify({ home, dataDir: process.env.AGENTIC_DATA_DIR, homedir: homedir() })}`);
});
