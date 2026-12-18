/** The OAuth redirect path the connectors hand out is the route table's callback path. */
import { expect, test } from "bun:test";
import { HTTP_ROUTES } from "@agentic/contracts";
import { OAUTH_CALLBACK_PATH } from "./oauth.js";

test("OAUTH_CALLBACK_PATH is the path of the table's OAuth callback route", () => {
  expect(HTTP_ROUTES.find((r) => r.id === "connectors.oauth-callback")?.path).toBe(OAUTH_CALLBACK_PATH);
});
