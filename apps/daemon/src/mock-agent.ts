import {
  type Envelope,
  ShowColorPickerArgs,
  ShowColorPickerResult,
  type ColorSwatch,
} from "@agentic/protocol";

export const MOCK_PALETTE: ColorSwatch[] = [
  { label: "Crimson", hex: "#DC143C" },
  { label: "Forest",  hex: "#228B22" },
  { label: "Azure",   hex: "#1E90FF" },
];

const MOCK_QUESTION = "Which color do you want?";

export type MockAgentInput =
  | Extract<Envelope, { type: "session_start" }>
  | Extract<Envelope, { type: "tool_result" }>
  | Extract<Envelope, { type: "tool_cancel" }>;

export type MockSessionState =
  | { phase: "awaiting_pick"; session_id: string; call_id: string }
  | { phase: "done"; session_id: string };

export type MockAgentError =
  | { kind: "malformed_tool_result"; detail: string }
  | { kind: "unexpected_message"; detail: string };

export type MockAgentResult =
  | { ok: true; nextState: MockSessionState; outbound: Envelope[]; finalText?: string }
  | { ok: false; error: MockAgentError; nextState: MockSessionState; outbound: Envelope[] };

export function advanceMockAgent(
  state: MockSessionState | undefined,
  inbound: MockAgentInput,
): MockAgentResult {
  if (state?.phase === "done") {
    return {
      ok: false,
      error: { kind: "unexpected_message", detail: `inbound '${inbound.type}' after session is done` },
      nextState: state,
      outbound: [],
    };
  }

  if (inbound.type === "session_start") {
    if (state !== undefined) {
      return {
        ok: false,
        error: { kind: "unexpected_message", detail: "session_start received while session already active" },
        nextState: state,
        outbound: [],
      };
    }
    const session_id = crypto.randomUUID();
    const call_id = crypto.randomUUID();
    const args = {
      picker: {
        primitive: "color-picker" as const,
        question: MOCK_QUESTION,
        palette: MOCK_PALETTE,
      },
    };
    const argsCheck = ShowColorPickerArgs.safeParse(args);
    if (!argsCheck.success) {
      return {
        ok: false,
        error: { kind: "unexpected_message", detail: `MOCK_PALETTE failed contract validation: ${argsCheck.error.message}` },
        nextState: { phase: "done", session_id },
        outbound: [],
      };
    }
    const outbound: Envelope[] = [
      {
        type: "session_ack",
        session_id,
        client_session_id: inbound.client_session_id,
      },
      {
        type: "tool_call",
        session_id,
        call_id,
        payload: { tool: "show_color_picker", args: argsCheck.data },
      },
    ];
    return {
      ok: true,
      nextState: { phase: "awaiting_pick", session_id, call_id },
      outbound,
    };
  }

  if (inbound.type === "tool_cancel") {
    if (state?.phase !== "awaiting_pick") {
      const fallbackState: MockSessionState = { phase: "done", session_id: inbound.session_id };
      return {
        ok: false,
        error: { kind: "unexpected_message", detail: `tool_cancel received while not awaiting_pick` },
        nextState: fallbackState,
        outbound: [],
      };
    }
    const outbound: Envelope[] = [
      { type: "session_end", session_id: state.session_id, reason: "cancelled" },
    ];
    return {
      ok: true,
      nextState: { phase: "done", session_id: state.session_id },
      outbound,
    };
  }

  if (inbound.type === "tool_result") {
    if (state?.phase !== "awaiting_pick") {
      const fallbackState: MockSessionState = { phase: "done", session_id: inbound.session_id };
      return {
        ok: false,
        error: { kind: "unexpected_message", detail: `tool_result received while not awaiting_pick` },
        nextState: fallbackState,
        outbound: [],
      };
    }
    const parsed = ShowColorPickerResult.safeParse(inbound.payload.result);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          kind: "malformed_tool_result",
          detail: `ShowColorPickerResult validation failed: ${parsed.error.message}`,
        },
        nextState: state,
        outbound: [],
      };
    }
    const picked = parsed.data.picked;
    const finalText = `you picked ${picked.label} (${picked.hex}), fun fact: ${picked.label} is a great choice!`;
    const outbound: Envelope[] = [
      { type: "session_end", session_id: state.session_id, reason: "completed" },
    ];
    return {
      ok: true,
      nextState: { phase: "done", session_id: state.session_id },
      outbound,
      finalText,
    };
  }

  return {
    ok: false,
    error: { kind: "unexpected_message", detail: `unhandled inbound type: ${(inbound as { type: string }).type}` },
    nextState: state ?? { phase: "done", session_id: "" },
    outbound: [],
  };
}
