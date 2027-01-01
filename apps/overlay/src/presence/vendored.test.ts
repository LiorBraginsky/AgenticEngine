import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DRAWN_CHARACTERS } from "./characters.js";

const HOME = join(import.meta.dir, "vendored");
const filesOf = (who: string): string[] =>
  readdirSync(join(HOME, who), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(join(HOME, who).length + 1));

test("every character is a folder with a record of its version", () => {
  const entries = readdirSync(HOME).sort();
  expect(entries).toEqual(DRAWN_CHARACTERS.flatMap((who) => [who, `${who}.json`]).sort());
});

test.each(DRAWN_CHARACTERS)("%s is exactly the version in its record: change it in engine-avatars, then run `bun run character`", (who) => {
  const record = JSON.parse(readFileSync(join(HOME, `${who}.json`), "utf8")) as { commit: string; files: Record<string, string> };
  expect(record.commit).toMatch(/^[0-9a-f]{40}$/);
  const now = Object.fromEntries(filesOf(who).map((name) => [name, createHash("sha256").update(readFileSync(join(HOME, who, name))).digest("hex")]));
  expect(now).toEqual(record.files);
});
