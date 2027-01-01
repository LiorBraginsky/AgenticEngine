import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorManager, ConnectorStore, createMemoryConnectorSecrets } from "../domains/connectors/index.js";
import type { ModelClient } from "../domains/models/index.js";
import type { Screen } from "../domains/screen/index.js";
import type { SettingsStore } from "../domains/settings/index.js";
import { wireMacControl } from "./mac-control.js";

let dataDir = "";
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

test("the window may go with a request only while See the screen is on and there is something that sees", () => {
  dataDir = mkdtempSync(join(tmpdir(), "mac-control-"));
  const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dataDir, "none.json") });
  const { approvals } = new ConnectorManager({ store, port: () => 0 });
  const kept: { seeScreen?: boolean } = {};
  let screen: Screen | undefined = {} as Screen;
  wireMacControl({ approvals, judge: () => ({}) as ModelClient, screen: () => screen, settings: () => ({ get: () => kept }) as unknown as SettingsStore });

  expect(approvals.maySee()).toBe(true);
  kept.seeScreen = false;
  expect(approvals.maySee()).toBe(false);
  kept.seeScreen = true;
  screen = undefined;
  expect(approvals.maySee()).toBe(false);
});
