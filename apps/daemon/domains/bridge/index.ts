/** The bridge domain's door: everything code outside the domain may import from it. */
export { ApprovalHost, quietWhileAsking, VoiceApprovals, writeApproveMcpConfig } from "./approvals.js";
export type { AskContext, Decision } from "./approvals.js";
export { APPROVE_SERVER_FLAG, runApproveServer } from "./approve-server.js";
export { ClaudeCodeBridge } from "./claude-code-bridge.js";
export type { AnnounceResult, BridgeFallback } from "./claude-code-bridge.js";
export { CLAUDE_CODE_STATUS_TOOL, CLAUDE_CODE_TOOL, ClaudeCodeTool } from "./claude-code-tool.js";
export type { ClaudeCodeProjects, ClaudeCodeRunner, ProjectRef } from "./claude-code-tool.js";
export { findClaudeBinary, HeadlessClaudeCode, tooBroad } from "./headless.js";
export type { HeadlessState } from "./headless.js";
