/**
 * The first-party approval card (ADR-0022 §5) as the daemon emits it: the card itself (constant
 * HTML, tool names, the arguments summary) lives in @agentic/contracts (approval-card.ts), shared
 * with the overlay; here it is checked against the `show_app` wire schema before it is shown.
 */
import { ShowAppArgs } from "@agentic/protocol";
import { approvalCardArgs } from "@agentic/contracts";
import type { PendingApproval } from "./approvals.js";

export {
  APPROVAL_CARD_HTML,
  APPROVAL_CARD_TITLE,
  APPROVAL_TOOL_NAME,
  APPROVE_ALWAYS_TOOL,
  APPROVE_TOOL,
  DENY_TOOL,
} from "@agentic/contracts";

/** The `show_app` args for a pending approval: constant HTML, the details only in tool_input. */
export function approvalCardApp(a: PendingApproval): ShowAppArgs | undefined {
  const args = approvalCardArgs(a);
  const check = ShowAppArgs.safeParse(args);
  if (!check.success) {
    console.error("[connectors] approval card rejected:", check.error.issues[0]?.message ?? "invalid");
    return undefined;
  }
  return check.data;
}
