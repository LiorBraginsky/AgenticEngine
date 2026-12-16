import { type AnnounceResult, ApprovalHost, ClaudeCodeBridge, ClaudeCodeTool, type Decision, quietWhileAsking, VoiceApprovals, writeApproveMcpConfig } from "../domains/bridge/index.js";
import type { EndConversationTool, VoiceHub } from "../domains/voice/index.js";
import { createProjectWorkers, type ProjectsTool } from "../domains/projects/index.js";
import type { SocketBinding } from "@agentic/kernel";
import type { SocketData } from "./conversation-socket.js";

/** Engine's own tool planes that come and go: filled in by startDaemon (and the external agents). */
export type EngineTools = { claudeCode?: ClaudeCodeTool; endConversation?: EndConversationTool; projects?: ProjectsTool };

/** With the external agents off no permission question can ever wait. */
export const NO_QUESTION_WAITING = { waiting: false } as const;

/** What the external-agent feature adds to a running daemon; it exists only when switched on. */
export interface ExternalAgents {
  bridge: ClaudeCodeBridge;
  approvals: VoiceApprovals;
  stop(): void;
}

/**
 * The external-agent feature: the Claude Code bridge's sink and fallback, voice approvals, the
 * project workers (registry, discovery, headless `claude`), the approval host and the brain's
 * Claude Code and project tools. startDaemon calls this only when the switch is on.
 */
export function wireExternalAgents(o: {
  bridge: ClaudeCodeBridge;
  voiceHub: VoiceHub;
  dataDir: string;
  env: Record<string, string | undefined>;
  settingsFolder: () => string | null;
  engineTools: EngineTools;
}): ExternalAgents {
  const { bridge: claudeCodeBridge, voiceHub, dataDir, env } = o;
  // While a permission question waits for the user's answer, Claude's words are not spoken: the
  // model must not talk right before the user's "yes" (spec claude-code-voice-approvals).
  const voiceApprovals: VoiceApprovals = new VoiceApprovals({
    speak: (text, opts) => voiceHub.announce(text, opts),
    folder: (): string | undefined => projectWorkers.sessions.current()?.path,
  });
  const claudeSays = (text: string): AnnounceResult => quietWhileAsking(voiceApprovals, (t) => voiceHub.announce(t))(text);
  claudeCodeBridge.setSink(claudeSays);
  claudeCodeBridge.onChange(() => voiceHub.bridgeChanged());
  // claude-code-headless-voice: with no channel connected, turns go to a headless `claude -p`.
  // engine-master-agent: one headless worker per project, from the project registry.
  // claude-code-voice-approvals: its permission prompts are asked aloud; the next spoken turn answers.
  const projectWorkers = createProjectWorkers({
    dataDir,
    env,
    settingsFolder: o.settingsFolder,
    speak: (text) => void claudeSays(text),
    approvalConfig: (projectId): string | undefined => writeApproveMcpConfig(approvalHost, undefined, projectId),
  });
  const approvalHost: ApprovalHost = new ApprovalHost({
    dataDir,
    ask: (tool, input, signal, session): Promise<Decision> => voiceApprovals.ask(tool, input, signal, projectWorkers.askContext(session)),
  });
  claudeCodeBridge.setAnswerTaker(
    (text, startedAt) => voiceApprovals.answer(text, startedAt),
    () => voiceApprovals.waiting,
  );
  claudeCodeBridge.setFallback(projectWorkers.voiceFallback);
  // engine-claude-code-tool: the brain hands tasks to the project workers; reports are said when quiet.
  o.engineTools.claudeCode = new ClaudeCodeTool({ projects: projectWorkers.claudeProjects, voice: voiceHub, questionWaiting: () => voiceApprovals.waiting });
  o.engineTools.projects = projectWorkers.projectsTool;
  return {
    bridge: claudeCodeBridge,
    approvals: voiceApprovals,
    stop: () => {
      o.engineTools.claudeCode?.stop(); // engine-claude-code-tool: first, so a stopping runner starts no summary
      claudeCodeBridge.stop(); // claude-code-voice-bridge: close the channel socket
      voiceApprovals.cancel(); // claude-code-voice-approvals: a waiting question is denied
      approvalHost.stop();
    },
  };
}

/**
 * The external-agent feature's routes: `/bridge` (claude-code-voice-bridge, the engine-voice
 * channel). Off, it binds nothing and the router answers the socket surface's `off` refusal.
 */
export function externalAgentSockets(external: ExternalAgents | undefined): { "socket.bridge"?: SocketBinding<SocketData> } {
  return external ? { "socket.bridge": { data: () => ({ sessionIds: new Set<string>(), bridge: true }) } } : {};
}
