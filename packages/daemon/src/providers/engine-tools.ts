/**
 * Engine's own tools: a fourth tool plane beside memory, connectors and show_app
 * (spec engine-claude-code-tool). The provider declares them and routes their calls here.
 */
import type { ModelClient, ModelToolDef } from "../models/types.js";

/**
 * Extra tool rounds a turn may spend on engine tools: e.g. list the projects, open one in the IDE,
 * hand it a task (spec engine-master-agent), plus one status call.
 */
export const ENGINE_CALLS_MAX_PER_TURN = 4;

/** Per-turn state shared by the engine tools of one brain turn. */
export interface EngineToolTurn {
  /** The brain model of this turn (tools that need a follow-up model call reuse it). */
  model: ModelClient;
  /**
   * Untrusted text (a connector result, a memory search, a tool report) already reached the model
   * this turn. Tools that start an agent refuse then: the request may not be the user's.
   */
  untrustedSeen: boolean;
  /** Names of engine tools that already acted this turn (one start per turn). */
  used: Set<string>;
}

export interface EngineToolResult {
  /** The tool_result text for the model. */
  content: string;
  /** The content carries untrusted text: later tools of the turn must treat the turn as tainted. */
  untrusted?: boolean;
}

export interface EngineToolPort {
  /** The tools to declare this turn (may change between turns, e.g. once a binary is found). */
  tools(): ModelToolDef[];
  handles(name: string): boolean;
  /** Never throws: a failure is a result the model reads. */
  call(name: string, input: unknown, turn: EngineToolTurn): Promise<EngineToolResult>;
}

/** Several engine tool planes as one port: the first that handles a name gets its calls. */
export function combineEngineTools(ports: () => EngineToolPort[]): EngineToolPort {
  return {
    tools: () => ports().flatMap((p) => p.tools()),
    handles: (name) => ports().some((p) => p.handles(name)),
    call: (name, input, turn) => {
      const port = ports().find((p) => p.handles(name));
      return port ? port.call(name, input, turn) : Promise.resolve({ content: JSON.stringify({ ok: false, error: "not ready" }) });
    },
  };
}
