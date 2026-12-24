import type { ModelClient, ModelToolDef } from "../models/index.js";

export const ENGINE_CALLS_MAX_PER_TURN = 4;

export const SESSION_END_CLOSED_BY_REQUEST = "closed_by_request";

export interface EngineToolTurn {
  model: ModelClient;
  untrustedSeen: boolean;
  previousTurnOwnWords?: boolean;
  said?: string;
  used: Set<string>;
  clientSessionId?: string;
  threadId?: string;
  closeWindow?: boolean;
}

export interface EngineToolResult {
  content: string;
  untrusted?: boolean;
}

export interface EngineToolPort {
  tools(): ModelToolDef[];
  handles(name: string): boolean;
  returnsOwnWords?(name: string): boolean;
  call(name: string, input: unknown, turn: EngineToolTurn): Promise<EngineToolResult>;
  promptSection?(threadId: string | undefined, tools: boolean): string;
}

