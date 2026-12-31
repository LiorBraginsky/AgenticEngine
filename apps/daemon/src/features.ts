import { type AnnounceResult, ApprovalHost, ClaudeCodeBridge, ClaudeCodeTool, type Decision, quietWhileAsking, VoiceApprovals, writeApproveMcpConfig } from "../domains/bridge/index.js";
import type { AddLanguageTool, EndConversationTool, VoiceHub } from "../domains/voice/index.js";
import { createProjectWorkers, type ProjectsTool } from "../domains/projects/index.js";
import type { SocketBinding } from "@agentic/kernel";
import type { SocketData } from "./conversation-socket.js";

export type EngineTools = { claudeCode?: ClaudeCodeTool; endConversation?: EndConversationTool; addLanguage?: AddLanguageTool; projects?: ProjectsTool };

export const NO_QUESTION_WAITING = { waiting: false } as const;

export interface ExternalAgents {
  bridge: ClaudeCodeBridge;
  approvals: VoiceApprovals;
  stop(): void;
}

export function wireExternalAgents(o: {
  bridge: ClaudeCodeBridge;
  voiceHub: VoiceHub;
  dataDir: string;
  env: Record<string, string | undefined>;
  settingsFolder: () => string | null;
  engineTools: EngineTools;
}): ExternalAgents {
  const { bridge: claudeCodeBridge, voiceHub, dataDir, env } = o;
  const voiceApprovals: VoiceApprovals = new VoiceApprovals({
    speak: (text, opts) => voiceHub.announce(text, opts),
    folder: (): string | undefined => projectWorkers.sessions.current()?.path,
  });
  const claudeSays = (text: string): AnnounceResult => quietWhileAsking(voiceApprovals, (t) => voiceHub.announce(t))(text);
  claudeCodeBridge.setSink(claudeSays);
  claudeCodeBridge.onChange(() => voiceHub.bridgeChanged());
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
  claudeCodeBridge.setWorking(() => projectWorkers.claudeProjects.active().some((p) => p.state === "working") || (o.engineTools.claudeCode?.reporting ?? false));
  o.engineTools.claudeCode = new ClaudeCodeTool({ projects: projectWorkers.claudeProjects, voice: voiceHub, questionWaiting: () => voiceApprovals.waiting });
  o.engineTools.projects = projectWorkers.projectsTool;
  return {
    bridge: claudeCodeBridge,
    approvals: voiceApprovals,
    stop: () => {
      o.engineTools.claudeCode?.stop();
      claudeCodeBridge.stop();
      voiceApprovals.cancel();
      approvalHost.stop();
    },
  };
}

export function externalAgentSockets(external: ExternalAgents | undefined): { "socket.bridge"?: SocketBinding<SocketData> } {
  return external ? { "socket.bridge": { data: () => ({ sessionIds: new Set<string>(), bridge: true }) } } : {};
}
