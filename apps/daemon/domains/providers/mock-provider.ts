import {
  advanceMockAgent,
  type MockSessionState,
} from "../../src/mock-agent.js";
import type { AgentProvider, ProviderError, ProviderResult, ProviderSessionState, SessionMessage } from "./provider.js";

export const mockProvider: AgentProvider = {
  id: "mock",

  async advance(
    state: ProviderSessionState | undefined,
    inbound: Parameters<AgentProvider["advance"]>[1],
  ): Promise<ProviderResult> {
    let reducerState: MockSessionState | undefined;
    if (inbound.type === "session_start" || state === undefined) {
      reducerState = undefined;
    } else if (state.phase === "awaiting_pick") {
      reducerState = {
        phase: "awaiting_pick",
        session_id: state.session_id,
        call_id: state.call_id,
      };
    } else {
      reducerState = { phase: "done", session_id: state.session_id };
    }

    const result = advanceMockAgent(reducerState, inbound);

    const priorMessages: SessionMessage[] = state?.messages ?? [];
    const nextMessages: SessionMessage[] =
      inbound.type === "session_start"
        ? [...priorMessages, { role: "user", content: inbound.text ?? "" }]
        : [...priorMessages];

    let nextState: ProviderSessionState;
    if (result.nextState.phase === "awaiting_pick") {
      nextState = {
        phase: "awaiting_pick",
        session_id: result.nextState.session_id,
        call_id: result.nextState.call_id,
        messages: nextMessages,
      };
    } else {
      nextState = {
        phase: "done",
        session_id: result.nextState.session_id,
        messages: nextMessages,
      };
    }

    if (result.ok) {
      return {
        ok: true,
        nextState,
        outbound: result.outbound,
        ...(result.finalText !== undefined ? { finalText: result.finalText } : {}),
      };
    } else {
      const error: ProviderError = result.error;
      return {
        ok: false,
        error,
        nextState,
        outbound: result.outbound,
      };
    }
  },
};
