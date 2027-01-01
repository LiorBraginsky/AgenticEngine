import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as claimsWithoutCalls from "./adapters/claims-without-calls.js";
import * as google from "./adapters/google.js";
import * as openaiCompat from "./adapters/openai-compat.js";
import * as fileLock from "./chatgpt-auth/file-lock.js";
import * as oauthItemStore from "./chatgpt-auth/oauth-item-store.js";
import * as record from "./chatgpt-auth/record.js";
import * as signInModule from "./chatgpt-auth/sign-in.js";
import * as tokenSource from "./chatgpt-auth/token-source.js";
import * as completeModule from "./complete.js";
import * as config from "./config.js";
import * as contextBudget from "./context-budget.js";
import * as cost from "./cost.js";
import * as door from "./index.js";
import * as ledger from "./ledger.js";
import * as modelServer from "./model-server.js";
import * as observe from "./observe.js";
import * as roleClient from "./role-client.js";
import * as speech from "./speech.js";
import * as chatAdapters from "./adapters/chat/index.js";
import * as speechAdapters from "./adapters/speech/index.js";
import * as toolSupport from "./tool-support.js";
import * as types from "./types.js";
import * as vendorModels from "./vendor-models.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("models door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "BrainToolDetector",
      "CHATGPT_HOST_ID_ACCOUNT",
      "CHATGPT_OAUTH_ACCOUNT",
      "CHAT_CONNECTIONS",
      "CHOOSE_MODEL_AGAIN",
      "DEFAULT_ROLE_MODELS",
      "ENDPOINT_PROFILES",
      "LOCAL_BUDGET_CHARS",
      "MODEL_CHOICE_UNREAD",
      "MODEL_FILE_SUFFIX",
      "MODEL_SERVER_PORT",
      "MODEL_SERVER_URL",
      "ModelLedger",
      "ModelServer",
      "REMOTE_BUDGET_CHARS",
      "SPEECH_ADAPTERS",
      "SUPPORTED_PROVIDERS",
      "SpeechError",
      "SpeechServices",
      "UNKNOWN_USAGE",
      "askForList",
      "billingOf",
      "chatgptLockPath",
      "chunkedKeychainItem",
      "claimsWithoutCalls",
      "complete",
      "contextBudget",
      "createChatGPTTokenSource",
      "createGoogleModelClient",
      "createOpenAICompatModelClient",
      "createRoleBaseClient",
      "createRoleModelClient",
      "encodeRecord",
      "endpointBaseUrlVar",
      "endpointKeyOriginVar",
      "endpointProfileVar",
      "endpointToolsVar",
      "faultOf",
      "keychainItem",
      "listVendorModels",
      "modelServerArgv",
      "observeModelClient",
      "openaiJwks",
      "parseBaseUrl",
      "parseModelRef",
      "roleCredential",
      "roleIsSet",
      "roleTarget",
      "searchWeb",
      "serverSecretName",
      "signIn",
      "subscriptionSignedIn",
      "usableModels",
      "withCostRecording",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [claimsWithoutCalls, google, openaiCompat, fileLock, oauthItemStore, record, signInModule, tokenSource, completeModule, config, contextBudget, cost, ledger, modelServer, observe, roleClient, speech, chatAdapters, speechAdapters, toolSupport, types, vendorModels];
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
