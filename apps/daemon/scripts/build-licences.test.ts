import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LICENCES_DIR, gatherLicences, licenceFiles, licencesMissingIn } from "./build-sidecar-lib.js";

const REPO = resolve(import.meta.dir, "../../..");
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "build-licences-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

test("the app carries every licence of the repo at the path that NOTICE names, and one that is lost or old is told", () => {
  const spirit = "repo/apps/overlay/src/presence/vendored/spirit";
  const kept = ["LICENSE", "NOTICE", "apps/overlay/src/presence/vendored/spirit/LICENSE", "apps/overlay/src/presence/vendored/spirit/THREE-LICENSE.txt", "packages/voice-worker/samples/CREDITS.txt"];
  for (const file of kept) put(`repo/${file}`, `text of ${file} ©`);
  put(`${spirit}/index.ts`, "code");
  put("repo/apps/overlay/src/settings/data-notice.ts", "code");
  const [repo, app] = [join(root, "repo"), join(root, "Engine.app")];
  expect(licencesMissingIn(app, repo)).toEqual(kept);

  const bundle = (): void => {
    gatherLicences(repo, join(root, "src-tauri"));
    rmSync(app, { recursive: true, force: true });
    const { resources } = (JSON.parse(readFileSync(join(REPO, "apps/overlay/src-tauri/tauri.bundle.conf.json"), "utf8")) as { bundle: { resources: Record<string, string> } }).bundle;
    cpSync(join(root, "src-tauri", LICENCES_DIR), join(app, "Contents/Resources", resources[`${LICENCES_DIR}/`] ?? "nowhere"), { recursive: true });
  };
  bundle();
  expect(licencesMissingIn(app, repo)).toEqual([]);

  put(`${spirit}/LICENSE`, "new terms");
  expect(licencesMissingIn(app, repo)).toEqual(["apps/overlay/src/presence/vendored/spirit/LICENSE"]);
  bundle();
  expect(licencesMissingIn(app, repo)).toEqual([]);
});

test("every licence file that NOTICE points to is one the app carries", () => {
  const carried = licenceFiles(REPO);
  expect(carried).toEqual(expect.arrayContaining(["LICENSE", "NOTICE", "packages/voice-worker/samples/CREDITS.txt"]));
  const named = [...readFileSync(join(REPO, "NOTICE"), "utf8").matchAll(/License: (\S+\/\S+)/g)].map((m) => m[1]);
  expect(named.filter((file) => file === undefined || !carried.includes(file))).toEqual([]);
});
