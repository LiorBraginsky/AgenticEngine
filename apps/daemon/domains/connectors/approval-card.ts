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
  STOP_WORK_TOOL,
  WORK_STATE_TOOL,
} from "@agentic/contracts";

export function approvalCardApp(a: PendingApproval): ShowAppArgs | undefined {
  const args = approvalCardArgs(a);
  const check = ShowAppArgs.safeParse(args);
  if (!check.success) {
    console.error("[connectors] approval card rejected:", check.error.issues[0]?.message ?? "invalid");
    return undefined;
  }
  return check.data;
}
