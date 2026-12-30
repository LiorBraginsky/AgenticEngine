import type { PageLine, PeriodLine, SessionMessage, TurnAction, TurnActionOutcome } from "../memory/index.js";
import type { Envelope } from "@agentic/protocol";

export type ReplyTextEvent =
  | { type: "delta"; text: string }
  | { type: "round_end"; toolUse: boolean; tools?: string[]; unsaved?: true }
  | { type: "done" };

export type { SessionMessage, TurnAction, TurnActionOutcome };

export interface MemoryTurnSlice {
  threadId: string;
  ordinalMap: Map<number, string>;
}

interface SessionStateExtras {
  memoryActionSlice?: MemoryTurnSlice;
  rememberedCount?: number;
  page?: readonly PageLine[];
  records?: readonly PeriodLine[];
  lastingCount?: number;
}

export type ProviderSessionState =
  | ({ phase: "awaiting_pick"; session_id: string; call_id: string; messages: SessionMessage[] } & SessionStateExtras)
  | ({ phase: "done"; session_id: string; messages: SessionMessage[] } & SessionStateExtras);

export type ProviderInput =
  | Extract<Envelope, { type: "session_start" }>
  | Extract<Envelope, { type: "tool_result" }>
  | Extract<Envelope, { type: "tool_cancel" }>;

export type ProviderError =
  | { kind: "malformed_tool_result"; detail: string }
  | { kind: "unexpected_message"; detail: string }
  | { kind: "provider_failure"; detail: string };

export type ProviderResult =
  | {
      ok: true;
      nextState: ProviderSessionState;
      outbound: Envelope[];
      finalText?: string;
      usedMemory?: boolean;
      modelCalls?: number;
    }
  | { ok: false; error: ProviderError; nextState: ProviderSessionState; outbound: Envelope[]; modelCalls?: number };

export type TurnInput = "voice" | "text";

export interface ReplyLanguage {
  conversation: string;
  offer: string | undefined;
}

export interface SpeechModel {
  name: string;
  via?: string;
}

export interface SpeechModels {
  hears: SpeechModel | undefined;
  hearsAgain: { lang: string; model: SpeechModel }[];
  speaks: { langs: string[]; model: SpeechModel | undefined; insteadOf?: SpeechModel }[];
}

export interface AdvanceHooks {
  emitEarly?: (envelope: Envelope) => void;
  onReplyText?: (ev: ReplyTextEvent) => void;
  threadId?: string;
  clientSessionId?: string;
  turnKept?: () => Promise<boolean>;
  input?: () => Promise<TurnInput>;
  spokenFrom?: () => number | undefined;
  speechModels?: () => SpeechModels | "off" | "failed";
  language?: () => Promise<ReplyLanguage | undefined>;
}

export interface AgentProvider {
  readonly id: string;
  readonly supportsMemoryActions?: boolean;
  advance(
    state: ProviderSessionState | undefined,
    inbound: ProviderInput,
    hooks?: AdvanceHooks,
  ): Promise<ProviderResult>;
}
