import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as answers from "./answers.js";
import * as approvalCard from "./approval-card.js";
import * as approvals from "./approvals.js";
import * as connectorPlane from "./connector-plane.js";
import * as engineExamplesServer from "./examples/engine-examples-server.js";
import * as fittingTools from "./fitting-tools.js";
import * as httpRoutes from "./http-routes.js";
import * as door from "./index.js";
import * as manager from "./manager.js";
import * as naming from "./naming.js";
import * as oauth from "./oauth.js";
import * as plan from "./plan.js";
import * as secrets from "./secrets.js";
import * as store from "./store.js";
import * as taskConnectors from "./task-connectors.js";
import * as workTools from "./work-tools.js";
import * as work from "./work.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("connectors door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "APPROVAL_CARD_HTML",
      "CONNECTOR_CALLS_MAX_PER_TURN",
      "CONNECTOR_SHARE",
      "CONNECTOR_TURN_BUDGET_MS",
      "ConnectorManager",
      "ConnectorOAuthProvider",
      "ConnectorStore",
      "ConnectorTurn",
      "ConnectorTurnBudget",
      "ENGINE_CONNECTOR_ID",
      "ENGINE_DID",
      "ENGINE_EXAMPLES_FLAG",
      "PendingApprovals",
      "TaskConnectors",
      "Work",
      "answerNow",
      "approvalCardApp",
      "connectorsRoutes",
      "createKeychainConnectorSecrets",
      "createMemoryConnectorSecrets",
      "fittingTools",
      "goOnAfter",
      "hiddenToolNames",
      "isCompiledModulePath",
      "oauthAccount",
      "openLinkMacOS",
      "refusal",
      "runEngineExamplesServer",
      "stepsTold",
      "withSpokenOutcome",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      answers,
      approvalCard,
      approvals,
      connectorPlane,
      engineExamplesServer,
      fittingTools,
      httpRoutes,
      manager,
      naming,
      oauth,
      plan,
      secrets,
      store,
      taskConnectors,
      work,
      workTools,
    ];
    expect(doorMismatches(door, sources)).toEqual([]);
  });

  test("no file inside the domain imports the door", () => {
    const files = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(ts|tsx)$/.test(name))
      .map((name) => {
        const path = join(import.meta.dir, name);
        return { path: relative(ROOT, path).split("\\").join("/"), text: readFileSync(path, "utf8") };
      });
    expect(files.map((f) => f.path)).toContain(DOOR);
    expect(doorSelfImports(files, DOOR)).toEqual([]);
  });
});
