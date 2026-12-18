import type { SessionMessage, TurnAction, TurnActionOutcome } from "../memory/index.js";
import type { Envelope } from "@agentic/protocol";

export type ReplyTextEvent =
  | { type: "delta"; text: string }
  /**
   * One model round finished; `toolUse` means more rounds follow. `tools`: the tool names that
   * round calls (captions show what the Engine is doing; names only, never arguments).
   */
  | { type: "round_end"; toolUse: boolean; tools?: string[] }
  /** The reply is complete (or failed): no more events for this id. */
  | { type: "done" };

export type { SessionMessage, TurnAction, TurnActionOutcome };

/**
 * The per-turn memory-action-tool slice (2c chunk-02, ADR-0016 decision 3):
 * the ordinal map derives from the EXACT post-filter `live` list injected THIS
 * turn (spec §3.3 D3b) — never raw DB rows, never LLM-echoed ids (D3a).
 */
export interface MemoryTurnSlice {
  threadId: string;
  ordinalMap: Map<number, string>; // ordinal (1..N) → distilled_facts.id
}

/**
 * Per-session state the provider reads/writes. Additive superset of the
 * mock's existing phase machine: phase fields stay; messages[] is new.
 * `memoryActionSlice?` is ONE additive OPTIONAL field (2c chunk-02) — the mock
 * ignores it (byte-unchanged, verified by the frozen mock-provider.ts diff).
 * `rememberedCount?` is how many leading `messages` are remembered facts that memory
 * injected this turn (index.ts, from retrieve's injectedFactIds); the LLM provider moves
 * exactly those into the system prompt (memory-block.ts). Absent means 0.
 */
interface SessionStateExtras {
  memoryActionSlice?: MemoryTurnSlice;
  rememberedCount?: number;
}

export type ProviderSessionState =
  | ({ phase: "awaiting_pick"; session_id: string; call_id: string; messages: SessionMessage[] } & SessionStateExtras)
  | ({ phase: "done"; session_id: string; messages: SessionMessage[] } & SessionStateExtras);

/** The three inbound envelopes a provider consumes (= existing MockAgentInput). */
export type ProviderInput =
  | Extract<Envelope, { type: "session_start" }>
  | Extract<Envelope, { type: "tool_result" }>
  | Extract<Envelope, { type: "tool_cancel" }>;

export type ProviderError =
  | { kind: "malformed_tool_result"; detail: string }
  | { kind: "unexpected_message"; detail: string }
  | { kind: "provider_failure"; detail: string }; // reserved for chunk-03 real adapters

/**
 * Typed result — NEVER throw (gotcha #9 carried forward). Mirrors MockAgentResult.
 */
export type ProviderResult =
  | {
      ok: true;
      nextState: ProviderSessionState;
      outbound: Envelope[];
      finalText?: string;
      /** The model marked its reply as drawing on a remembered fact shown this turn (memory-block.ts). */
      usedMemory?: boolean;
      /** Model calls this step made (a tool round is one call each); absent when the provider does not count. */
      modelCalls?: number;
    }
  | { ok: false; error: ProviderError; nextState: ProviderSessionState; outbound: Envelope[]; modelCalls?: number };

/**
 * The swappable seam — THIN (no `kind` field). Auth is INTERNAL to the adapter
 * — the port has no credential surface. advance() is async (imperative shell)
 * so a network adapter (chunk-03) fits the same signature the mock satisfies
 * trivially. agent-harness providers get a SEPARATE future sub-seam, not a
 * branch here (owner 2026-06-02; ADR-0010 revised).
 */
/**
 * Optional per-call hooks from the daemon. `emitEarly` sends an envelope to the overlay right
 * away, before advance() returns: a provider that takes long (a model call) acks the turn
 * first so the overlay swaps its 30s handshake limit for the turn limit. An envelope sent
 * this way must not appear again in the result's `outbound`. Providers may ignore hooks.
 */
export interface AdvanceHooks {
  emitEarly?: (envelope: Envelope) => void;
  /**
   * The reply text as the model streams it (voice: speak the first sentence early). In-process
   * only; never sent to the overlay. Providers that do not stream may ignore it.
   */
  onReplyText?: (ev: ReplyTextEvent) => void;
  /** The durable thread of this turn (session_start), when the daemon resolved one. Scopes the
   *  connector approval gate (ADR-0022 §5): a pending approval belongs to one thread. */
  threadId?: string;
  /** The overlay's client_session_id of this turn (session_start): a voice session's turn_link
   *  names it, so an engine tool can act on the spoken turn it answers (voice-end-conversation). */
  clientSessionId?: string;
  /**
   * A spoken turn is final only when the user did not go on talking right after it (the voice
   * continuation window): true once it is, false when it was taken back and merged into the
   * next turn. A provider awaits it before anything with an effect (a tool that acts, the stored
   * reply); a taken-back turn ends with no effect and leaves nothing in the thread. Absent: the
   * turn is final (typed). Never rejects.
   */
  turnKept?: () => Promise<boolean>;
}

export interface AgentProvider {
  readonly id: string; // e.g. "mock", "llm" (alias "anthropic-api")
  /** True when advance() runs the memory-action tool loop (ADR-0016 d.3). index.ts reads this
   *  capability instead of checking a provider id (ADR-0019 §3). Absent = false. */
  readonly supportsMemoryActions?: boolean;
  advance(
    state: ProviderSessionState | undefined,
    inbound: ProviderInput,
    hooks?: AdvanceHooks,
  ): Promise<ProviderResult>;
}
