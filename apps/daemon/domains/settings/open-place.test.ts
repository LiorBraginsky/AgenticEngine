import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import { handleSettingsHttp, type SettingsHttpDeps } from "./http-routes.js";
import { openFolderCommand } from "./open-place.js";
import { SettingsStore } from "./store.js";

let home: string;
let deps: SettingsHttpDeps;
let token: string;
let opened: string[];
let opens: boolean;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "open-place-"));
  opened = [];
  opens = true;
  const tokenStore = new TokenStore(home);
  token = tokenStore.token();
  const settings = new SettingsStore(home);
  deps = {
    settings,
    tokenStore,
    keyStatus: () => "missing",
    bootLayer: { applied: [], overriddenByEnv: [] },
    appliedSettings: () => settings.get(),
    env: {},
    logsDir: join(home, "logs"),
    openFolder: (dir) => {
      opened.push(dir);
      return Promise.resolve(opens);
    },
  };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const post = (body: unknown, bearer = token): Promise<Response> =>
  handleSettingsHttp(
    new Request("http://127.0.0.1:7777/settings/open", {
      method: "POST",
      headers: { host: "127.0.0.1:7777", authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    }),
    7777,
    deps,
  );

test("logs opens exactly the logs folder of the data folder", async () => {
  const res = await post({ what: "logs" });
  expect(res.status).toBe(204);
  expect(opened).toEqual([join(home, "logs")]);
  expect(openFolderCommand("/d/logs")).toEqual(["/usr/bin/open", "-a", "Finder", "/d/logs"]);
});

test.each([{}, { what: "keys" }, { what: "/etc" }, { what: ["logs"] }, { what: "logs", path: "/etc" }, { path: "/etc" }, null])("%j opens nothing", async (body) => {
  const res = await post(body);
  expect([res.status, await res.json()]).toEqual([400, { error: "bad_request" }]);
  expect(opened).toEqual([]);
});

test("without the right token nothing opens", async () => {
  expect((await post({ what: "logs" }, "wrong")).status).toBe(401);
  expect(opened).toEqual([]);
});

test("a folder that did not open is told as a failure", async () => {
  opens = false;
  const res = await post({ what: "logs" });
  expect([res.status, await res.json()]).toEqual([500, { error: "not_opened" }]);
});
