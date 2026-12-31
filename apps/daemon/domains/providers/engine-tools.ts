import type { ModelClient, ModelToolDef } from "../models/index.js";

export const ENGINE_CALLS_MAX_PER_TURN = 4;

export const SESSION_END_CLOSED_BY_REQUEST = "closed_by_request";

export interface EngineToolTurn {
  model: ModelClient;
  untrustedSeen: boolean;
  onlyOwnWords?: boolean;
  said?: string;
  turnedOn?: string;
  outsideBefore?: boolean;
  used: Set<string>;
  clientSessionId?: string;
  threadId?: string;
  closeWindow?: boolean;
}

export interface EngineToolResult {
  content: string;
  untrusted?: boolean;
  summary?: string;
}

export interface EngineToolPort {
  tools(): ModelToolDef[];
  handles(name: string): boolean;
  returnsOwnWords?(name: string): boolean;
  call(name: string, input: unknown, turn: EngineToolTurn): Promise<EngineToolResult>;
  onlyReads?(name: string): boolean;
  readAhead?(turn: EngineToolTurn): Promise<string | undefined>;
  promptSection?(threadId: string | undefined, tools: boolean): string;
  withoutMarks?(text: string): string;
  finishReply?(text: string, turn: EngineToolTurn): string;
  notDone?(said: string, called: readonly string[]): string | undefined;
}

