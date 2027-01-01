import { join } from "node:path";
import { ensureDir, homeDir } from "@agentic/kernel";
import { type AskContext, type BridgeFallback, type ClaudeCodeProjects, findClaudeBinary, HeadlessClaudeCode, type ProjectRef } from "../bridge/index.js";
import { discover } from "./discover.js";
import { ProjectsTool, type OpenFolder } from "./projects-tool.js";
import { ProjectRegistry, type Project } from "./registry.js";
import { ProjectSessions, type PooledRunner, type ResumePlan } from "./sessions.js";

export interface ProjectWorkersOptions {
  dataDir: string;
  env: Record<string, string | undefined>;
  settingsFolder: () => string | null;
  speak: (text: string) => void;
  approvalConfig: (projectId: string) => string | undefined;
  makeRunner?: (project: Project, resume: ResumePlan) => PooledRunner;
  discoverFn?: typeof discover;
  open?: OpenFolder;
}

export interface ProjectWorkers {
  registry: ProjectRegistry;
  sessions: ProjectSessions;
  claudeProjects: ClaudeCodeProjects;
  projectsTool: ProjectsTool;
  voiceFallback: BridgeFallback;
  askContext: (session: string | undefined) => AskContext;
}

export function createProjectWorkers(o: ProjectWorkersOptions): ProjectWorkers {
  const home = o.env.HOME || homeDir();
  const workspace = join(o.dataDir, "claude-workspace");
  const registry = new ProjectRegistry({
    dataDir: o.dataDir,
    home,
    discover: () => (o.discoverFn ?? discover)({ home, ...(o.env.CLAUDE_CONFIG_DIR ? { claudeDir: o.env.CLAUDE_CONFIG_DIR } : {}) }),
    seeds: () => {
      const out: { path: string; source: "engine" | "settings" }[] = [];
      try {
        ensureDir(workspace, { mode: 0o700 });
        out.push({ path: workspace, source: "engine" });
      } catch {
      }
      const legacy = o.settingsFolder();
      if (legacy) out.push({ path: legacy, source: "settings" });
      return out;
    },
  });
  const installed = (): { ok: boolean; reason?: string } =>
    findClaudeBinary(o.env) ? { ok: true } : { ok: false, reason: "Claude Code is not installed. Install it from claude.ai/install.sh and sign in once." };

  const makeRunner =
    o.makeRunner ??
    ((project: Project, resume: ResumePlan): PooledRunner =>
      new HeadlessClaudeCode({
        folder: () => project.path,
        dataDir: o.dataDir,
        env: o.env,
        speak: o.speak,
        approvalConfig: () => o.approvalConfig(project.id),
        resume,
        onSession: (id) => registry.recordSession(project.id, id),
        onResumeFailed: () => {
          if (resume) registry.forgetSession(project.id, resume.sessionId);
        },
      }));

  const fallbackProject = (): Project | undefined => {
    const legacy = o.settingsFolder();
    if (legacy) return registry.ensure(legacy, "settings");
    try {
      ensureDir(workspace, { mode: 0o700 });
    } catch {
      return undefined;
    }
    return registry.ensure(workspace, "engine");
  };

  const sessions = new ProjectSessions({ registry, make: makeRunner, installed, fallbackProject });
  const asProject = (ref: ProjectRef): Project | undefined => registry.get(ref.id);

  const claudeProjects: ClaudeCodeProjects = {
    get installed() {
      return installed();
    },
    current: () => sessions.current(),
    find: async (ref) => {
      await registry.refresh();
      return registry.find(ref);
    },
    acquire: (ref, fresh) => {
      const p = asProject(ref);
      return p ? sessions.acquire(p, fresh) : "That project is no longer known. List the projects again.";
    },
    active: () => sessions.active(),
  };

  const voiceFallback: BridgeFallback = {
    get available() {
      return installed().ok;
    },
    get unavailableReason() {
      return installed().reason;
    },
    forward: (text) => {
      const p = sessions.current();
      if (!p) return false;
      const runner = sessions.acquire(p);
      if (typeof runner === "string") {
        o.speak(runner);
        return false;
      }
      return runner.forward(text);
    },
    stop: () => sessions.stop(),
  };

  const askContext = (session: string | undefined): AskContext => {
    const p = session ? (sessions.projectOf(session) ?? registry.get(session)) : sessions.current();
    if (!p) return {};
    return { folder: p.path, ...(sessions.active().length > 1 ? { name: p.name } : {}) };
  };

  const projectsTool = new ProjectsTool({ registry, sessions, ...(o.open ? { open: o.open } : {}) });
  return { registry, sessions, claudeProjects, projectsTool, voiceFallback, askContext };
}
