/**
 * The approval card the daemon emits is the shared card from @agentic/contracts, checked with the
 * `show_app` wire schema: the overlay's dev gallery builds it the same way (approvalCardArgs +
 * ShowAppArgs.parse), so what the gallery shows cannot drift from what the daemon sends.
 */
import { expect, test } from "bun:test";
import * as contracts from "@agentic/contracts";
import { ShowAppArgs } from "@agentic/protocol";
import * as card from "./approval-card.js";
import * as approvals from "./approvals.js";
import * as naming from "./naming.js";

test("the daemon's card equals the shared builder's output after the wire check", () => {
  const pending = new approvals.PendingApprovals().create({
    threadId: "t1",
    connectorId: "notion",
    connectorName: "Notion",
    toolName: "create_page",
    arguments: { title: "Weekly plan", parent: "Work", deep: { a: [1, 2] } },
  });
  const emitted = card.approvalCardApp(pending);
  expect(emitted).toBeDefined();
  expect(emitted).toEqual(ShowAppArgs.parse(contracts.approvalCardArgs(pending)));
  expect(emitted?.app.tool_input["approval_id"]).toBe(pending.id);
});

test("the daemon's card names are the shared values themselves", () => {
  expect(card.APPROVAL_CARD_HTML).toBe(contracts.APPROVAL_CARD_HTML);
  expect(card.APPROVAL_CARD_TITLE).toBe(contracts.APPROVAL_CARD_TITLE);
  expect(card.APPROVAL_TOOL_NAME).toBe(contracts.APPROVAL_TOOL_NAME);
  expect(card.APPROVE_TOOL).toBe(contracts.APPROVE_TOOL);
  expect(card.APPROVE_ALWAYS_TOOL).toBe(contracts.APPROVE_ALWAYS_TOOL);
  expect(card.DENY_TOOL).toBe(contracts.DENY_TOOL);
  expect(approvals.summarizeArguments).toBe(contracts.summarizeArguments);
  expect(approvals.ARGS_SUMMARY_MAX_CHARS).toBe(contracts.ARGS_SUMMARY_MAX_CHARS);
  expect(naming.ENGINE_CONNECTOR_ID).toBe(contracts.ENGINE_CONNECTOR_ID);
});
