/**
 * Engine's own tools: a fourth tool plane beside memory, connectors and show_app
 * (spec engine-claude-code-tool). The provider declares them and routes their calls here.
 */
import type { ModelClient, ModelToolDef } from "../models/types.js";

/** Extra tool rounds a turn may spend on engine tools (Claude Code status + start, project tools, rituals tools). */
export const ENGINE_CALLS_MAX_PER_TURN = 4;

/**
 * `session_end.reason` of a turn the user asked to close Engine's window on (spec
 * voice-end-conversation, "Typed turns"). An open string of the frozen envelope: an overlay that
 * does not know it treats the turn as completed.
 */
export const SESSION_END_CLOSED_BY_REQUEST = "closed_by_request";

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
  /** The overlay's client_session_id of this turn, when it has one (ties a tool to its voice turn). */
  clientSessionId?: string;
  /** The durable thread of this turn (rituals bind a started run to one thread). */
  threadId?: string;
  /** end_conversation on a turn with no voice turn to end: the overlay closes its window after the reply. */
  closeWindow?: boolean;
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
  /**
   * Extra system-prompt text for this turn (e.g. open commitments, a ritual in progress), or "".
   * `tools` says whether this turn can call engine tools. Never throws.
   */
  promptSection?(threadId: string | undefined, tools: boolean): string;
}

