/**
 * LlmAgentProvider — the brain loop on top of the model layer (ADR-0019; Phase 2 spec S1).
 *
 * Implements the THIN AgentProvider port for ANY ModelClient (Anthropic today; any
 * provider once S2 adds adapters). Vendor-free: it never imports a model SDK.
 *
 * Architecture (functional-core / imperative-shell split):
 *   Pure core  — formatShowTextEnvelopes / formatErrorEnd (no I/O).
 *   Shell      — advance() runs the bounded memory-action tool loop over the model.
 *
 * Lint: no `any` outside test fixtures (strict-mode enforced).
 */

import { ShowTextArgs, type ShowAppArgs } from "@agentic/protocol";
import type { Envelope } from "@agentic/protocol";
import type {
  AdvanceHooks,
  AgentProvider,
  ProviderError,
  ProviderInput,
  ProviderResult,
  ProviderSessionState,
  SessionMessage,
  TurnAction,
} from "./provider.js";
import { renderActionSection, toolOutcome } from "./action-record.js";
import { composeSystemPrompt } from "./system-prompt.js";
import { markedOrdinals, renderMemorySection, splitRemembered, takeMemoryMarks } from "./memory-block.js";
import {
  memDebug,
  MEMORY_ACTIONS_MAX_PER_TURN,
  MEMORY_SEARCH_MAX_PER_TURN,
  type MemoryActionPort,
  type MemoryActionResult,
  type MemoryActionTurnContext,
  previewStr,
} from "../memory/index.js";
import { RememberRecord } from "./remember-record.js";
import { MEMORY_ACTION_TOOLS, buildMemoryToolsParam, serializeToolResult } from "./memory-action-tools.js";
import { complete, type ModelClient, type ModelMessage } from "../models/index.js";
import {
  CONNECTOR_CALLS_MAX_PER_TURN,
  ConnectorTurn,
  ConnectorTurnBudget,
  refusal,
  resolveSpokenApproval,
  withSpokenOutcome,
  type ConnectorToolPort,
} from "../connectors/index.js";
import { ENGINE_CALLS_MAX_PER_TURN, SESSION_END_CLOSED_BY_REQUEST, type EngineToolPort, type EngineToolTurn } from "./engine-tools.js";

// ── Pure formatters (functional core) ─────────────────────────────────────

/**
 * Builds the three outbound envelopes for a successful show_text flow.
 *
 * Envelope order is LOAD-BEARING:
 *   1. session_ack  — overlay learns session_id from this (must come FIRST)
 *   2. tool_call    — show_text with nested { text: { primitive:"text", content } }
 *   3. session_end  — reason "completed"
 *
 * Self-validates args with ShowTextArgs.safeParse (mirrors the mock's
 * ShowColorPickerArgs.safeParse guard).
 *
 * NOTE: this function returns Envelope[] | null when ShowTextArgs validation
 * fails (treated as provider_failure by the caller).
 */
export function formatShowTextEnvelopes(
  client_session_id: string | undefined,
  session_id: string,
  call_id: string,
  content: string,
): Envelope[] | null {
  const args = { text: { primitive: "text" as const, content } };
  const argsCheck = ShowTextArgs.safeParse(args);
  if (!argsCheck.success) {
    return null;
  }
  const envelopes: Envelope[] = [
    { type: "session_ack", session_id, client_session_id },
    {
      type: "tool_call",
      session_id,
      call_id,
      payload: { tool: "show_text", args: argsCheck.data },
    },
    { type: "session_end", session_id, reason: "completed" },
  ];
  return envelopes;
}

/**
 * Builds the error terminal envelopes.
 *
 * Envelope order is LOAD-BEARING:
 *   1. session_ack  — overlay confirms session before seeing the error
 *   2. session_end  — reason "error"
 */
export function formatErrorEnd(
  ids: { client_session_id: string | undefined; session_id: string },
  // detail is accepted for symmetry with callers that log it; not embedded in
  // the wire envelope to avoid leaking internal error strings to the overlay.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _detail: string,
): Envelope[] {
  const { client_session_id, session_id } = ids;
  return [
    { type: "session_ack", session_id, client_session_id },
    { type: "session_end", session_id, reason: "error" },
  ];
}


// ── memory-action tool dispatch (chunk 2c-02, ADR-0016 decision 3) ────────

/**
 * review FIX 4: honest fallback shipped instead of an empty show_text bubble
 * when the loop's `replyText` is empty after the network call(s) complete
 * (e.g. a `stop_reason:"max_tokens"` truncation before any text was emitted).
 */
export const EMPTY_REPLY_FALLBACK_TEXT =
  "I didn't get a reply together for that — could you try again?";

/**
 * Validates a scripted `tool_use` block's parsed `input` BEFORE calling the port
 * (gotcha #9 / cross-chunk fold: the loop must never throw across advance()).
 * Malformed args map to EXISTING typed result codes (no new code — the set is
 * spec-frozen): a malformed forget target → `not_in_view`; missing/bad
 * `expected_text` → `stale_target`; missing/bad `fact` → `rejected_by_scan`.
 * The try/catch is a defensive backstop — the port itself never throws, but a
 * malformed-input path here must not either.
 */
async function dispatchTool(
  name: string,
  input: unknown,
  port: MemoryActionPort,
  ctx: MemoryActionTurnContext,
): Promise<MemoryActionResult> {
  const i = (input ?? {}) as Record<string, unknown>;
  try {
    if (name === "memory_forget") {
      if (typeof i["ordinal"] !== "number" || !Number.isInteger(i["ordinal"])) {
        return { ok: false, code: "not_in_view", message: "I couldn't tell which listed item to forget — give me its number." };
      }
      if (typeof i["expected_text"] !== "string") {
        return { ok: false, code: "stale_target", message: "I need the exact current text of that fact to safely forget it." };
      }
      const reason = typeof i["reason"] === "string" ? i["reason"] : undefined;
      return port.forget(ctx, { ordinal: i["ordinal"], expected_text: i["expected_text"], reason });
    }
    if (name === "memory_remember") {
      if (typeof i["fact"] !== "string") {
        return { ok: false, code: "rejected_by_scan", message: "I couldn't read the note text to remember." };
      }
      if (i["replaces_ordinal"] !== undefined && (typeof i["replaces_ordinal"] !== "number" || !Number.isInteger(i["replaces_ordinal"]))) {
        return { ok: false, code: "not_in_view", message: "I couldn't tell which listed item to replace." };
      }
      if (i["expected_text"] !== undefined && typeof i["expected_text"] !== "string") {
        return { ok: false, code: "stale_target", message: "I need the exact current text of the fact I'm replacing." };
      }
      return port.remember(ctx, {
        fact: i["fact"],
        replaces_ordinal: i["replaces_ordinal"] as number | undefined,
        expected_text: i["expected_text"] as string | undefined,
      });
    }
    if (name === "memory_search") {
      if (typeof i["query"] !== "string") return { ok: true, action: "search", results: [] }; // malformed → honest empty (no throw, no new code)
      const scope = i["scope"] === "facts" || i["scope"] === "archive" || i["scope"] === "all" ? i["scope"] : "all";
      return await port.search(ctx, { query: i["query"], scope });
    }
    // Closed set (ADR-0016 decision 2) ⇒ unreachable via the declared tools[]; defensive only.
    return { ok: false, code: "not_in_view", message: "Unknown memory tool." };
  } catch (err) {
    console.error(
      "[llm-agent-provider] memory tool threw (should not happen):",
      err instanceof Error ? err.message : err,
    );
    // review FIX 5: branch the fallback code on the tool name — `stale_target`
    // reads as forget-flavored ("that fact no longer exists / changed"), which
    // is a misleading label to hand back for a thrown memory_remember.
    if (name === "memory_search") return { ok: true, action: "search", results: [] }; // read: empty is honest, never a forget-flavored refusal
    const code = name === "memory_remember" ? "rejected_by_scan" : "stale_target";
    return { ok: false, code, message: "That memory action couldn't be completed." };
  }
}

/**
 * Best-effort preview of a tool call's user-supplied fact/target text, for the
 * MEMORY_DEBUG `action` glass-box channel (chunk 2c-03, spec §3.9). Never
 * throws — carries only content the tool call already holds, no secret.
 */
function actionInputPreview(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const src = name === "memory_remember" ? i["fact"] : i["expected_text"];
  return typeof src === "string" ? src : "";
}

/** hybrid-05: typed debug-fields helper for the MEMORY_DEBUG `search` channel (spec §3.6 D6b).
 *  NO `any` — mirrors the malformed-input tolerance dispatchTool's memory_search branch applies. */
function searchDebugFields(input: unknown): { scope: string; query: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const scope = i["scope"] === "facts" || i["scope"] === "archive" || i["scope"] === "all" ? i["scope"] : "all";
  return { scope, query: typeof i["query"] === "string" ? i["query"] : "" };
}


// ── Factory ────────────────────────────────────────────────────────────────

export interface LlmAgentProviderOptions {
  /** Port id (selects the provider via LLM_PROVIDER). */
  id: string;
  /** The `brain` role's model. */
  model: ModelClient;
  /** ADR-0016 decision 3 DI seam. Present AND the model supports tools ⇒ `tools` is
   *  declared and the bounded tool loop runs. Absent ⇒ no tools on the request, no loop. */
  memoryActionPort?: MemoryActionPort;
  /** Phase 3a D3 DI seam: MCP connector tools, the third tool plane. Present AND the model
   *  supports tools AND a connector is enabled ⇒ its tools are declared (with or without memory). */
  connectorToolPort?: ConnectorToolPort;
  /** Engine's own tools (spec engine-claude-code-tool), declared when the model supports tools. */
  engineToolPort?: EngineToolPort;
}

/**
 * Phase 3a D4: puts the turn's ONE show_app right after session_ack, before show_text.
 * Pure; `envelopes` is the formatShowTextEnvelopes output.
 */
export function withShowApp(envelopes: Envelope[], session_id: string, app: ShowAppArgs | undefined): Envelope[] {
  if (!app) return envelopes;
  const appCall: Envelope = {
    type: "tool_call",
    session_id,
    call_id: crypto.randomUUID(),
    payload: { tool: "show_app", args: app },
  };
  return [envelopes[0]!, appCall, ...envelopes.slice(1)];
}

/** The turn's session_end says the user asked to close (spec voice-end-conversation, "Typed turns"). */
function withCloseReason(envelopes: Envelope[]): Envelope[] {
  return envelopes.map((e) => (e.type === "session_end" ? { ...e, reason: SESSION_END_CLOSED_BY_REQUEST } : e));
}

export function createLlmAgentProvider(opts: LlmAgentProviderOptions): AgentProvider {
  const model = opts.model;
  // Capabilities, not vendor ids (ADR-0019 §3): the loop runs only when the model can call tools.
  const port = model.capabilities.tools ? opts.memoryActionPort : undefined;
  const connectorPort = model.capabilities.tools ? opts.connectorToolPort : undefined;
  const enginePort = model.capabilities.tools ? opts.engineToolPort : undefined;

  return {
    id: opts.id,
    supportsMemoryActions: port !== undefined,

    async advance(
      state: ProviderSessionState | undefined,
      inbound: ProviderInput,
      hooks?: AdvanceHooks,
    ): Promise<ProviderResult> {
      // ── display-only park guard (no interactive loop for show_text) ──────
      if (inbound.type === "tool_result" || inbound.type === "tool_cancel") {
        const fallback_session_id =
          inbound.session_id ?? (state?.session_id ?? "");
        const fallbackState: ProviderSessionState = state ?? {
          phase: "done",
          session_id: fallback_session_id,
          messages: [],
        };
        const error: ProviderError = {
          kind: "unexpected_message",
          detail: `${opts.id} provider received '${inbound.type}'; show_text is display-only`,
        };
        return { ok: false, error, nextState: fallbackState, outbound: [] };
      }

      // ── session_start ───────────────────────────────────────────────────
      const session_id = crypto.randomUUID();
      const call_id = crypto.randomUUID();
      const client_session_id = inbound.client_session_id;

      const priorMessages: SessionMessage[] = state?.messages ?? [];
      const userMessage: SessionMessage = { role: "user", content: inbound.text ?? "" };
      const messages: SessionMessage[] = [...priorMessages, userMessage];

      // Terminal state (used for error paths too)
      const doneState: ProviderSessionState = { phase: "done", session_id, messages };

      // Ack the turn now, before the model call, when the daemon gives an early channel: the
      // overlay then waits for the turn (silence is bounded by the stall watch), not 30s for
      // the first envelope. The formatters still start with session_ack; it is dropped below.
      const ackedEarly = hooks?.emitEarly !== undefined;
      hooks?.emitEarly?.({ type: "session_ack", session_id, client_session_id });
      const withoutEarlyAck = (envs: Envelope[]): Envelope[] =>
        ackedEarly ? envs.filter((e) => e.type !== "session_ack") : envs;

      // The turn's connector plane; declared before `fail` so a failed turn drops its approval.
      let connectorTurn: ConnectorTurn | undefined = undefined;
      // Model calls of this turn, for the turn trace: a turn with tools is several calls.
      let modelCalls = 0;
      const fail = (detail: string): ProviderResult => {
        // A failed turn emitted no approval card: its pending approval must not survive.
        connectorTurn?.abandon();
        const error: ProviderError = { kind: "provider_failure", detail };
        return {
          ok: false,
          error,
          nextState: doneState,
          outbound: withoutEarlyAck(formatErrorEnd({ client_session_id, session_id }, detail)),
          modelCalls,
        };
      };

      // voice continuation gate (AdvanceHooks.turnKept): asked once, before the first effect.
      let keptOnce: Promise<boolean> | undefined;
      const kept = (): Promise<boolean> =>
        (keptOnce ??= hooks?.turnKept ? hooks.turnKept().catch(() => true) : Promise.resolve(true));
      // The user went on talking: this half of the turn ends with no effect and stores nothing
      // (the merged turn carries the user's words). "cancelled" shows no card.
      const takenBack = (): ProviderResult => {
        connectorTurn?.abandon();
        return {
          ok: true,
          nextState: { phase: "done", session_id, messages: priorMessages },
          outbound: withoutEarlyAck([
            { type: "session_ack", session_id, client_session_id },
            { type: "session_end", session_id, reason: "cancelled" },
          ]),
          modelCalls,
        };
      };
      const useMemory = port !== undefined;
      const includeSearch = useMemory && (port?.canSearch ?? false); // spec §3.6 D6d
      // Remembered facts go to the system prompt as one numbered section, not as fake user
      // messages (memory-block.ts): small models echoed the per-message label back.
      const { facts, conversation } = splitRemembered(
        priorMessages,
        state?.rememberedCount ?? 0,
        (state?.memoryActionSlice?.ordinalMap.size ?? 0) > 0,
      );
      const memorySection = renderMemorySection(facts);
      // What the earlier replies of this conversation ran: the history keeps only their words.
      const actionSection = renderActionSection(conversation);
      const basePrompt = composeSystemPrompt(useMemory, includeSearch);
      let engineSection = "";
      try {
        engineSection = opts.engineToolPort?.promptSection?.(hooks?.threadId, enginePort !== undefined) ?? "";
      } catch (err) {
        console.error("[brain] engine prompt section failed:", err instanceof Error ? err.name : "non-Error thrown");
      }
      const systemPromptText = [basePrompt, engineSection, actionSection, memorySection].filter((x) => x.length > 0).join("\n\n");
      // One connector time budget for the whole turn: the spoken run below, listing, calls, show_app.
      const connectorBudget = connectorPort ? new ConnectorTurnBudget() : undefined;
      // ADR-0022 §5: a short yes/no answering the card this thread was just shown is resolved by
      // the daemon before the model runs (the model can never approve). The outcome reaches the
      // model as a delimited block in front of THIS turn's user message (never the system
      // prompt), with any connector or error text wrapped as UNTRUSTED DATA.
      const gate = connectorPort?.approvals;
      // A spoken yes/no would run (or drop) the approval now: a half the user goes on with must not.
      const answersCard = hooks?.threadId !== undefined && gate?.pending.forThread(hooks.threadId).some((ap) => ap.cardShownAt !== undefined);
      if (answersCard && !(await kept())) return takenBack();
      const spoken =
        gate && connectorBudget
          ? await resolveSpokenApproval(gate, hooks?.threadId, inbound.text ?? "", connectorBudget.remaining())
          : undefined;
      if (spoken) console.log(`[connectors] approval ${spoken.kind} by the user's reply: ${spoken.approval.connectorId}/${spoken.approval.toolName}`);
      // Phase 3a D3: the connector plane (never throws; no enabled connector ⇒ no tools).
      connectorTurn = connectorPort
        ? await ConnectorTurn.open(connectorPort, {
            reservedToolNames: Object.keys(MEMORY_ACTION_TOOLS),
            ...(connectorBudget ? { budget: connectorBudget } : {}),
            ...(hooks?.threadId !== undefined ? { threadId: hooks.threadId } : {}),
          })
        : undefined;
      const connectorTools = connectorTurn?.tools ?? [];
      const engineTools = enginePort?.tools() ?? [];
      const useTools = useMemory || connectorTools.length > 0 || engineTools.length > 0;
      // stable across rounds
      const toolsParam = [...(useMemory ? buildMemoryToolsParam(includeSearch) : []), ...connectorTools, ...engineTools];
      // C1 backstop grows by the connector call cap only when connector tools are declared.
      const roundBackstop =
        MEMORY_ACTIONS_MAX_PER_TURN +
        MEMORY_SEARCH_MAX_PER_TURN +
        (connectorTools.length > 0 ? CONNECTOR_CALLS_MAX_PER_TURN : 0) +
        (engineTools.length > 0 ? ENGINE_CALLS_MAX_PER_TURN : 0);
      // Shared by the engine tools of this turn: untrusted text seen, tools already used.
      // A spoken answer to a connector card puts that connector's result into this turn's message.
      const engineTurn: EngineToolTurn = {
        model,
        untrustedSeen: spoken !== undefined,
        used: new Set(),
        ...(hooks?.clientSessionId !== undefined ? { clientSessionId: hooks.clientSessionId } : {}),
        ...(hooks?.threadId !== undefined ? { threadId: hooks.threadId } : {}),
      };
      const slice = state?.memoryActionSlice;
      // Constructed ONCE per turn (spec §7 CLOSED): the SAME object is handed
      // to every port call this turn, so the shared cap counter (actionsUsed)
      // is enforced across the whole turn, not per-call. "" is a defensive
      // floor — production always populates the slice when useTools (index.ts).
      const turnCtx: MemoryActionTurnContext | undefined = useMemory
        ? { threadId: slice?.threadId ?? "", ordinalMap: slice?.ordinalMap ?? new Map(), actionsUsed: 0, searchesUsed: 0 }
        : undefined;

      const convo: ModelMessage[] = [...conversation, userMessage].map((m) => ({ role: m.role, content: m.content }));
      // Only this turn's model input carries the block; the stored history keeps the user's words.
      if (spoken) convo[convo.length - 1] = { role: "user", content: withSpokenOutcome(userMessage.content, spoken) };
      let replyText = "";
      // The tools this turn ran (name + outcome), kept with the reply for later turns.
      const turnActions: TurnAction[] = [];
      // The facts this turn's remember calls created or replaced, by the ids the port returned
      // (never by text): the only source of a remembered line's fact (Undo). RAM only (endTurn).
      const remembers = new RememberRecord(turnCtx?.ordinalMap ?? new Map());
      let rounds = 0;
      let requestTools = useTools;

      // #42/#43 latency note: worst case is (MEMORY_ACTIONS_MAX_PER_TURN +
      // MEMORY_SEARCH_MAX_PER_TURN) + 1 = 7 sequential model calls. Memory action tools are
      // DAEMON-INTERNAL (ADR-0016): the overlay receives NO envelope until this loop emits the
      // final show_text, so the WHOLE loop runs inside the overlay's 30s handshake timeout.
      // Streaming to the overlay is Phase 4 (the wire protocol is frozen).
      //
      // review FIX 4: tool-capable turns get a larger budget (1024 vs 512) because
      // tool-call JSON shares it with the reply text.
      const tapText = hooks?.onReplyText;
      try {
        for (;;) {
          modelCalls++;
          const res = await complete(
            model,
            {
              system: systemPromptText,
              // Prompt caching on the system prompt (R2). The tiny prompt is below the
              // provider's cache minimum, so this is a documented no-op today.
              cacheSystem: true,
              messages: convo,
              // review FIX 1 (BLOCKER): `tools` must stay declared for the ENTIRE turn once
              // useTools is true (providers such as Anthropic 400 a convo holding tool calls with no `tools`).
              // The forced-final round uses toolChoice "none" instead of dropping `tools`.
              ...(useTools ? { tools: toolsParam } : {}),
              ...(useTools && !requestTools ? { toolChoice: "none" as const } : {}),
              maxTokens: useTools ? 1024 : 512,
            },
            undefined,
            tapText ? (delta) => tapText({ type: "delta", text: delta }) : undefined,
          );

          if (!res.ok) {
            console.error(`[${opts.id}] model error:`, res.kind, res.detail);
            tapText?.({ type: "done" });
            return fail(res.detail);
          }

          const lastRound = !requestTools || res.stopReason !== "tool_use" || res.toolCalls.length === 0;
          tapText?.(
            lastRound
              ? { type: "round_end", toolUse: false }
              : { type: "round_end", toolUse: true, tools: res.toolCalls.map((tu) => tu.name) },
          );
          if (lastRound) {
            // review FIX 4 (residual): a `max_tokens` truncation mid-tool-generation can land
            // here with empty text; the empty-guard below is the minimal hardening.
            replyText = res.text;
            break;
          }

          // A read (memory_search) has no effect; anything else waits until the turn is final.
          if (res.toolCalls.some((tu) => tu.name !== "memory_search") && !(await kept())) {
            tapText?.({ type: "done" });
            return takenBack();
          }
          convo.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
          // Connector calls of this round start together (independent servers; dispatch() counts
          // its cap synchronously, in call order, and never throws). Memory calls stay a
          // SEQUENTIAL await loop (hybrid-05): their cap-counting is order-dependent (the shared
          // turnCtx counters mutate per call). Results keep the model's call order.
          const connectorCalls = res.toolCalls.map((tu) =>
            connectorTurn?.handles(tu.name) ? connectorTurn.dispatch(tu.name, tu.input) : undefined,
          );
          const results: Array<{ callId: string; name: string; content: string }> = [];
          for (const [i, tu] of res.toolCalls.entries()) {
            const connectorResult = connectorCalls[i];
            if (connectorResult) {
              results.push({ callId: tu.id, name: tu.name, content: await connectorResult });
              // SaaS/web text is in the turn now: no engine tool may start an agent after it.
              engineTurn.untrustedSeen = true;
              continue;
            }
            if (enginePort?.handles(tu.name) && engineTools.some((t) => t.name === tu.name)) {
              const r = await enginePort.call(tu.name, tu.input, engineTurn);
              if (r.untrusted) engineTurn.untrustedSeen = true;
              results.push({ callId: tu.id, name: tu.name, content: r.content });
              continue;
            }
            if (!port || !turnCtx) {
              // Not a declared tool (no memory plane this turn): an honest error, nothing runs.
              results.push({ callId: tu.id, name: tu.name, content: refusal("unknown tool") });
              continue;
            }
            const result = await dispatchTool(tu.name, tu.input, port, turnCtx);
            // Search results quote stored text and past messages: treated as untrusted (spec).
            if (tu.name === "memory_search") engineTurn.untrustedSeen = true;
            if (result.ok && result.action === "search") {
              // MEMORY_DEBUG `search` channel (hybrid-05, spec §3.6 D6b): reads have NO audit
              // event, so this line is the only observability.
              const { scope, query } = searchDebugFields(tu.input);
              memDebug("search", {
                threadId: turnCtx.threadId,
                scope,
                query: previewStr(query),
                resultCount: result.results.length,
                withheldCount: result.results.filter((r) => r.withheld).length,
              });
            } else {
              // MEMORY_DEBUG `action` channel (chunk 2c-03, spec §3.9): one line per result.
              memDebug("action", {
                threadId: turnCtx.threadId,
                tool: tu.name,
                outcome: result.ok ? "applied" : `refused-${result.code}`,
                ...(result.ok && result.factId !== undefined ? { factId: result.factId } : {}),
                factPreview: previewStr(actionInputPreview(tu.name, tu.input)),
              });
              // review-gate FIX 5: a memory_search REFUSAL still gets a `search`-channel line.
              if (tu.name === "memory_search" && !result.ok) {
                const { scope, query } = searchDebugFields(tu.input);
                memDebug("search", {
                  threadId: turnCtx.threadId,
                  scope,
                  query: previewStr(query),
                  resultCount: 0,
                  refused: result.code,
                });
              }
            }
            remembers.note(tu.name, tu.input, result);
            results.push({ callId: tu.id, name: tu.name, content: serializeToolResult(result) });
          }
          convo.push({ role: "tool", results });
          for (const r of results) turnActions.push({ tool: r.name, outcome: toolOutcome(r.content) });

          rounds++;
          // C1 backstop (spec §3.6 D6b): bound tool-executing rounds at write-cap + read-cap;
          // the port's per-tool caps are the real terminators. This ONLY flips requestTools
          // (→ toolChoice "none"), never the presence of `tools`.
          if (rounds >= roundBackstop) requestTools = false;
        }
      } catch (err: unknown) {
        // Never-throw port (gotcha #9): ModelClient streams never throw, so this is a backstop.
        console.error(`[${opts.id}] unexpected error:`, err instanceof Error ? `${err.name}: ${err.message}` : err);
        tapText?.({ type: "done" });
        return fail("provider unavailable");
      }
      tapText?.({ type: "done" });
      if (!(await kept())) return takenBack();

      // The "used memory" mark is for the daemon: it never reaches the user or the stored thread.
      const marked = takeMemoryMarks(replyText, facts.length);
      // The facts the marks name, by the ordinal map of this turn's injected facts (never ids the model wrote).
      const ordinalMap = state?.memoryActionSlice?.ordinalMap;
      const recalled = (marked.used ? markedOrdinals(replyText, facts.length) : []).flatMap((n) => {
        const id = ordinalMap?.get(n);
        return id === undefined ? [] : [id];
      });
      replyText = marked.text;
      // review FIX 4: never ship an empty show_text bubble.
      if (!replyText) replyText = EMPTY_REPLY_FALLBACK_TEXT;

      const textEnvelopes = formatShowTextEnvelopes(client_session_id, session_id, call_id, replyText);
      if (!textEnvelopes) {
        // Defensive: ShowTextArgs.safeParse rejected the content (never-throw discipline).
        return fail("show_text args validation failed");
      }
      // Phase 3a D4: at most one show_app (an approval card, else the last app-bearing call), before show_text.
      const shownApp = await connectorTurn?.showApp();
      // A typed "close": the turn ends with the reason the overlay closes its window on. Not when
      // the turn leaves something for the user to answer or watch (an app or approval card, a
      // started agent, outside text): the window must stay for it.
      const close =
        engineTurn.closeWindow === true && shownApp === undefined && !engineTurn.untrustedSeen && engineTurn.used.size === 1;
      const outbound = withShowApp(close ? withCloseReason(textEnvelopes) : textEnvelopes, session_id, shownApp);
      // The approval becomes answerable by voice only now that its card is actually emitted.
      connectorTurn?.settleApproval(shownApp);

      const nextState: ProviderSessionState = {
        phase: "done",
        session_id,
        messages: [...messages, {
          role: "assistant",
          content: replyText,
          ...(turnActions.length > 0 ? { actions: turnActions } : {}),
          ...(recalled.length > 0 ? { recalled } : {}),
          ...(remembers.made.length > 0 ? { remembered: remembers.made } : {}),
          ...(remembers.replaced.length > 0 ? { replaced: remembers.replaced } : {}),
        }],
      };
      return { ok: true, nextState, outbound: withoutEarlyAck(outbound), finalText: replyText, modelCalls, ...(marked.used ? { usedMemory: true } : {}) };
    },
  };
}
