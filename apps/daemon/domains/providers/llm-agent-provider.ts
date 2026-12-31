import { background } from "@agentic/kernel";
import type { AnswerProblem } from "@agentic/contracts";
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
} from "./provider.js";
import { renderActionSection } from "./action-record.js";
import { problemOf } from "./answer-problem.js";
import { HistoryBudget } from "./history-cut.js";
import { TurnRequest } from "./turn-request.js";
import { FromFirstWord } from "./wordless.js";
import { ConnectorOffers } from "./offered-connectors.js";
import { OutsideText, type OutsideTurn } from "./outside-text.js";
import { personWords } from "./person-words.js";
import { composeSystemPrompt, renderRules, type AutomaticFacts } from "./system-prompt.js";
import { renderReplyLanguage, renderThisTurn } from "./this-turn.js";
import { renderToday, systemClock, type Clock } from "./today.js";
import { renderPageSection } from "./page-block.js";
import { renderRecordsSection } from "./records-block.js";
import { markedOrdinals, renderMemorySection, splitRemembered, takeMemoryMarks } from "./memory-block.js";
import {
  memDebug,
  MEMORY_ACTIONS_MAX_PER_TURN,
  MEMORY_SEARCH_MAX_PER_TURN,
  type MemoryActionPort,
  type MemoryActionResult,
  type MemoryActionTurnContext,
  SEARCH_FAILED,
} from "../memory/index.js";
import { TurnRecord } from "./turn-record.js";
import { MEMORY_ACTION_TOOLS, buildMemoryToolsParam, serializeToolResult } from "./memory-action-tools.js";
import { CHOOSE_MODEL_AGAIN, complete, type ModelClient, type ModelMessage, type ModelToolCall } from "../models/index.js";
import {
  CONNECTOR_CALLS_MAX_PER_TURN,
  ConnectorTurn,
  ConnectorTurnBudget,
  refusal,
  resolveSpokenApproval,
  withSpokenOutcome,
  type ConnectorToolPort,
} from "../connectors/index.js";
import { unlessAborted } from "./unless-aborted.js";
import { ENGINE_CALLS_MAX_PER_TURN, SESSION_END_CLOSED_BY_REQUEST, type EngineToolPort, type EngineToolTurn } from "./engine-tools.js";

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

export function formatErrorEnd(ids: { client_session_id: string | undefined; session_id: string }, reason: AnswerProblem | "error" = "error"): Envelope[] {
  const { client_session_id, session_id } = ids;
  return [
    { type: "session_ack", session_id, client_session_id },
    { type: "session_end", session_id, reason },
  ];
}

export const EMPTY_REPLY_FALLBACK_TEXT =
  "I didn't get a reply together for that — could you try again?";

export const MEMORY_CORRECTION_TEXT =
  "That did not go the way I just said. Please check it in the Memory window.";

function inPersonWords(input: unknown, turn: EngineToolTurn): unknown {
  if (!turn.untrustedSeen && turn.outsideBefore === false && turn.said) return input;
  const { quote, ...rest } = (input ?? {}) as Record<string, unknown>;
  const theirs = typeof quote === "string" ? personWords(turn.said ?? "", quote) : undefined;
  return theirs === undefined ? undefined : { ...rest, fact: theirs };
}

function dispatchTool(
  name: string,
  input: unknown,
  port: MemoryActionPort,
  ctx: MemoryActionTurnContext,
): MemoryActionResult {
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
    return { ok: false, code: "not_in_view", message: "Unknown memory tool." };
  } catch (err) {
    console.error(
      "[llm-agent-provider] memory tool threw (should not happen):",
      err instanceof Error ? err.message : err,
    );
    const code = name === "memory_remember" ? "rejected_by_scan" : "stale_target";
    return { ok: false, code, message: "That memory action couldn't be completed." };
  }
}

async function dispatchSearch(input: unknown, port: MemoryActionPort, ctx: MemoryActionTurnContext): Promise<MemoryActionResult> {
  const i = (input ?? {}) as Record<string, unknown>;
  const query = typeof i["query"] === "string" ? i["query"] : undefined;
  const asked = i["when"] === undefined || i["when"] === null ? "" : String(i["when"]).trim();
  const when = asked === "" ? undefined : asked;
  if (query === undefined && when === undefined) return { ok: false, code: "nothing_to_search", message: "Give `query`, `when` or both." };
  const scope = i["scope"] === "facts" || i["scope"] === "archive" || i["scope"] === "all" ? i["scope"] : "all";
  try {
    return await port.search(ctx, { scope, ...(query !== undefined ? { query } : {}), ...(when !== undefined ? { when } : {}) });
  } catch (err) {
    console.error(
      "[llm-agent-provider] memory tool threw (should not happen):",
      err instanceof Error ? err.message : err,
    );
    return SEARCH_FAILED;
  }
}

function actionInputText(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const src = name === "memory_remember" ? i["fact"] : i["expected_text"];
  return typeof src === "string" ? src : "";
}

function searchDebugFields(input: unknown): { scope: string; query: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const scope = i["scope"] === "facts" || i["scope"] === "archive" || i["scope"] === "all" ? i["scope"] : "all";
  return { scope, query: typeof i["query"] === "string" ? i["query"] : "" };
}

const ENGINE_MEMORY_TOOLS = new Set(["memory_remember", "memory_forget"]);

interface MemoryWrite {
  callId: string;
  name: string;
  input: unknown;
  result: MemoryActionResult;
  content: string;
}

interface HeldWrites {
  foreseen: MemoryWrite[];
  shown: Extract<ModelMessage, { role: "tool" }>;
  done: Promise<MemoryWrite[] | undefined>;
}

const outcomeOf = ({ result }: MemoryWrite): string => (result.ok && result.action === "search" ? result.action : result.message);

const lastReply = (conversation: readonly SessionMessage[]): SessionMessage | undefined => conversation.findLast((m) => m.role === "assistant");

function lastReplyOwnWords(conversation: readonly SessionMessage[], port: EngineToolPort): boolean {
  const last = lastReply(conversation);
  if (last?.usedUnknownTools) return false;
  return (last?.actions ?? []).every(
    ({ tool, label }) => label?.kind !== "connector" && (ENGINE_MEMORY_TOOLS.has(tool) || port.returnsOwnWords?.(tool) === true),
  );
}

export interface LlmAgentProviderOptions {
  id: string;
  model: ModelClient;
  memoryActionPort?: MemoryActionPort;
  connectorToolPort?: ConnectorToolPort;
  engineToolPort?: EngineToolPort;
  clock?: Clock;
  rules?: () => readonly string[];
  automaticFacts?: () => AutomaticFacts;
  outsideText?: OutsideText;
}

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

function withCloseReason(envelopes: Envelope[]): Envelope[] {
  return envelopes.map((e) => (e.type === "session_end" ? { ...e, reason: SESSION_END_CLOSED_BY_REQUEST } : e));
}

export function createLlmAgentProvider(opts: LlmAgentProviderOptions): AgentProvider {
  const model = opts.model;
  const port = model.capabilities.tools ? opts.memoryActionPort : undefined;
  const connectorPort = model.capabilities.tools ? opts.connectorToolPort : undefined;
  const enginePort = model.capabilities.tools ? opts.engineToolPort : undefined;
  const outsideText = opts.outsideText ?? new OutsideText();
  const historyBudget = new HistoryBudget(model.ref);
  const connectorOffers = new ConnectorOffers(model.ref);
  const automaticFacts = opts.automaticFacts ?? ((): AutomaticFacts => "on");

  return {
    id: opts.id,
    supportsMemoryActions: port !== undefined,

    async advance(
      state: ProviderSessionState | undefined,
      inbound: ProviderInput,
      hooks?: AdvanceHooks,
    ): Promise<ProviderResult> {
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

      const session_id = crypto.randomUUID();
      const call_id = crypto.randomUUID();
      const client_session_id = inbound.client_session_id;

      const priorMessages: SessionMessage[] = state?.messages ?? [];
      const userMessage: SessionMessage = { role: "user", content: inbound.text ?? "" };
      const messages: SessionMessage[] = [...priorMessages, userMessage];

      const doneState: ProviderSessionState = { phase: "done", session_id, messages };

      const ackedEarly = hooks?.emitEarly !== undefined;
      hooks?.emitEarly?.({ type: "session_ack", session_id, client_session_id });
      const withoutEarlyAck = (envs: Envelope[]): Envelope[] =>
        ackedEarly ? envs.filter((e) => e.type !== "session_ack") : envs;

      let connectorTurn: ConnectorTurn | undefined = undefined;
      let outsideTurn: OutsideTurn | undefined = undefined;
      let modelCalls = 0;
      const fail = (detail: string, reason?: AnswerProblem): ProviderResult => {
        connectorTurn?.abandon();
        outsideTurn?.dropped();
        const error: ProviderError = { kind: "provider_failure", detail };
        return {
          ok: false,
          error,
          nextState: doneState,
          outbound: withoutEarlyAck(formatErrorEnd({ client_session_id, session_id }, reason)),
          modelCalls,
        };
      };

      let keptOnce: Promise<boolean> | undefined;
      const kept = (): Promise<boolean> =>
        (keptOnce ??= hooks?.turnKept ? hooks.turnKept().catch(() => true) : Promise.resolve(true));
      const phraseWentOn = new AbortController();
      const takenBack = (): ProviderResult => {
        connectorTurn?.abandon();
        outsideTurn?.dropped();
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
      const factsAtStart = automaticFacts();
      const includeSearch = useMemory && (port?.canSearch ?? false);
      const { facts, conversation } = splitRemembered(
        priorMessages,
        state?.rememberedCount ?? 0,
        (state?.memoryActionSlice?.ordinalMap.size ?? 0) > 0,
      );
      const outside = outsideText.turnStarted(hooks?.threadId, conversation.length > 0);
      outsideTurn = outside;
      const afterUnknown = lastReply(conversation)?.usedUnknownTools === true;
      const lastingCount = Math.min(state?.lastingCount ?? 0, facts.length);
      const memorySection = renderMemorySection(facts.slice(lastingCount), lastingCount);
      const actionSection = renderActionSection(conversation, state?.memoryActionSlice?.ordinalMap);
      const basePrompt = composeSystemPrompt(useMemory, includeSearch, factsAtStart);
      let engineSection = "";
      try {
        engineSection = opts.engineToolPort?.promptSection?.(hooks?.threadId, enginePort !== undefined) ?? "";
      } catch (err) {
        console.error("[brain] engine prompt section failed:", err instanceof Error ? err.name : "non-Error thrown");
      }
      const notDone = (called: readonly string[]): string | undefined => (inbound.trigger === "user" ? enginePort?.notDone?.(inbound.text ?? "", called) : undefined);
      const input = inbound.trigger === "cron" ? undefined : await hooks?.input?.();
      const gate = connectorPort?.approvals;
      const answersCard = hooks?.threadId !== undefined && gate?.pending.forThread(hooks.threadId).some((ap) => ap.cardShownAt !== undefined);
      const sections = (parts: string[]): string => parts.filter((x) => x.length > 0).join("\n\n");
      const fixedSystemText = sections([basePrompt, renderRules(opts.rules ?? (() => [])), renderToday(opts.clock ?? systemClock)]);
      const lastingSystemText = sections([fixedSystemText, renderMemorySection(facts.slice(0, lastingCount)), renderPageSection(state?.page ?? [])]);
      const replyLanguage = inbound.trigger === "user" ? renderReplyLanguage(await hooks?.language?.()) : "";
      const systemPromptText = sections([lastingSystemText, replyLanguage, engineSection, renderThisTurn(model.ref, input, inbound.trigger === "external", enginePort !== undefined, hooks?.speechModels?.()), notDone([]) ?? "", renderRecordsSection(state?.records ?? []), actionSection, memorySection]);
      const connectorBudget = connectorPort ? new ConnectorTurnBudget() : undefined;
      if (answersCard && !(await kept())) return takenBack();
      const spoken =
        gate && connectorBudget
          ? await resolveSpokenApproval(gate, hooks?.threadId, afterUnknown || inbound.trigger !== "user" ? "" : inbound.text ?? "", connectorBudget.remaining(), hooks?.spokenFrom?.())
          : undefined;
      if (spoken) console.log(`[connectors] approval ${spoken.kind} by the user's reply: ${spoken.approval.connectorId}/${spoken.approval.toolName}`);
      connectorTurn = connectorPort
        ? await ConnectorTurn.open(connectorPort, {
            reservedToolNames: Object.keys(MEMORY_ACTION_TOOLS),
            ...(connectorBudget ? { budget: connectorBudget } : {}),
            ...(hooks?.threadId !== undefined ? { threadId: hooks.threadId } : {}),
          })
        : undefined;
      const offered = connectorOffers.open(connectorTurn, userMessage.content, conversation);
      const engineTools = enginePort?.tools() ?? [];
      const memoryTools = useMemory ? buildMemoryToolsParam(includeSearch, factsAtStart !== "off") : [];
      const roundBackstop =
        MEMORY_ACTIONS_MAX_PER_TURN +
        MEMORY_SEARCH_MAX_PER_TURN +
        (offered.tools.length > 0 ? CONNECTOR_CALLS_MAX_PER_TURN : 0) +
        (engineTools.length > 0 ? ENGINE_CALLS_MAX_PER_TURN : 0);
      const engineTurn: EngineToolTurn = {
        model,
        untrustedSeen: spoken !== undefined,
        used: new Set(),
        onlyOwnWords: inbound.trigger === "user" && enginePort !== undefined && lastReplyOwnWords(conversation, enginePort),
        said: inbound.trigger === "user" ? userMessage.content : "",
        outsideBefore: outside.before || afterUnknown,
        ...(hooks?.clientSessionId !== undefined ? { clientSessionId: hooks.clientSessionId } : {}),
        ...(hooks?.threadId !== undefined ? { threadId: hooks.threadId } : {}),
      };
      const sawOutsideText = (): void => {
        engineTurn.untrustedSeen = true;
        outside.read();
      };
      if (spoken) sawOutsideText();
      const slice = state?.memoryActionSlice;
      const turnCtx: MemoryActionTurnContext | undefined = useMemory
        ? { threadId: slice?.threadId ?? "", ordinalMap: slice?.ordinalMap ?? new Map(), actionsUsed: 0, searchesUsed: 0 }
        : undefined;

      const asked = spoken ? { ...userMessage, content: withSpokenOutcome(userMessage.content, spoken) } : userMessage;
      const request = new TurnRequest({ systemText: systemPromptText, fixedSystemChars: fixedSystemText.length, lastingSystemChars: lastingSystemText.length, conversation, asked, offered, memoryTools, engineTools }, historyBudget);
      let replyText = "";
      const record = new TurnRecord(turnCtx?.ordinalMap ?? new Map(), connectorTurn);
      if (spoken && spoken.kind !== "declined") record.noteApproved(spoken.approval.connectorName, spoken.approval.toolName, spoken.kind === "ran");
      let requestTools = true;

      const switchedOff = (tu: ModelToolCall): boolean => tu.name === "memory_remember" && automaticFacts() === "off";
      const writeMemory = (tu: ModelToolCall, refused: boolean, memory: MemoryActionPort, ctx: MemoryActionTurnContext): MemoryWrite => {
        const call = { callId: tu.id, name: tu.name };
        if (refused || switchedOff(tu)) {
          const result = memory.refuseSwitchedOff(ctx);
          return { ...call, input: tu.input, result, content: serializeToolResult(result) };
        }
        const allowed = tu.name === "memory_remember" ? inPersonWords(tu.input, engineTurn) : tu.input;
        const result = allowed === undefined ? memory.refuseUnquoted(ctx, actionInputText(tu.name, tu.input)) : dispatchTool(tu.name, allowed, memory, ctx);
        const stored = allowed !== undefined && allowed !== tu.input ? actionInputText(tu.name, allowed) : undefined;
        return { ...call, input: allowed ?? tu.input, result, content: serializeToolResult(result, stored) };
      };
      const noteWrite = ({ callId, name, input: written, result }: MemoryWrite): void => {
        memDebug("action", {
          threadId: turnCtx?.threadId,
          tool: name,
          outcome: result.ok ? "applied" : `refused-${result.code}`,
          ...(result.ok && result.action !== "search" && result.factId !== undefined ? { factId: result.factId } : {}),
          factLen: actionInputText(name, written).length,
        });
        record.noteMemory(callId, name, written, result);
      };
      let held: HeldWrites | undefined;
      let toCorrect = false;
      const settleHeld = async (): Promise<"as foreseen" | "changed" | "taken back"> => {
        const waiting = held;
        held = undefined;
        if (!waiting) return "as foreseen";
        const writes = await waiting.done;
        if (!writes) return "taken back";
        for (const w of writes) noteWrite(w);
        waiting.shown.results = writes.map(({ callId, name, content }) => ({ callId, name, content }));
        record.noteResults(waiting.shown.results);
        if (writes.every((w, i) => outcomeOf(w) === outcomeOf(waiting.foreseen[i]!))) return "as foreseen";
        toCorrect = true;
        return "changed";
      };

      const onlyReads = (name: string): boolean => name === "memory_search" || connectorTurn?.onlyReads(name) === true || enginePort?.onlyReads?.(name) === true;
      const tapText = hooks?.onReplyText;
      if (hooks?.turnKept) background(kept().then((ok) => { if (!ok) phraseWentOn.abort(); }), "brain");
      try {
        for (;;) {
          modelCalls++;
          let streamed = false;
          const useTools = request.tools.length > 0;
          const toCheck = request.askedAgain ? undefined : notDone(request.called);
          const words = tapText && new FromFirstWord((text) => { streamed = true; tapText({ type: "delta", text }); }, toCheck !== undefined);
          let res = await complete(model, request.toModel(requestTools), phraseWentOn.signal, words && ((delta) => words.add(delta)));

          if (phraseWentOn.signal.aborted) {
            tapText?.({ type: "done" });
            return takenBack();
          }
          const first = request.firstReplyInsteadOf(res, streamed);
          if (first) words?.goBackTo(first.text);
          res = first ?? res;
          if (!res.ok && !streamed && (res.kind === "too_long" || res.kind === "bad_request") && request.sendLess(res.kind)) continue;
          if (!res.ok) {
            console.error(`[${opts.id}] model error:`, res.kind, res.detail);
            if ((await settleHeld()) === "taken back") {
              tapText?.({ type: "done" });
              return takenBack();
            }
            if (toCorrect) {
              replyText = MEMORY_CORRECTION_TEXT;
              break;
            }
            if (res.detail === CHOOSE_MODEL_AGAIN) {
              replyText = CHOOSE_MODEL_AGAIN;
              break;
            }
            tapText?.({ type: "done" });
            return fail(res.detail, problemOf(res.kind, model.ref.local));
          }

          request.accepted();
          if (request.askAgain(res, spoken !== undefined && spoken.kind !== "declined", toCheck)) continue;
          words?.flush();
          const lastRound = !useTools || !requestTools || res.stopReason !== "tool_use" || res.toolCalls.length === 0;
          const unsaved = res.toolCalls.filter(switchedOff);
          tapText?.(
            lastRound
              ? { type: "round_end", toolUse: false }
              : { type: "round_end", toolUse: true, tools: res.toolCalls.filter((tu) => !unsaved.includes(tu)).map((tu) => tu.name), ...(unsaved.length > 0 ? { unsaved: true as const } : {}) },
          );
          const settled = await settleHeld();
          if (settled === "taken back") {
            tapText?.({ type: "done" });
            return takenBack();
          }
          if (lastRound) {
            if (settled === "changed") continue;
            replyText = res.text;
            break;
          }

          if (port && turnCtx && hooks?.turnKept && res.toolCalls.every((tu) => ENGINE_MEMORY_TOOLS.has(tu.name))) {
            const foreseen = port.rehearse(() => {
              const ctx = { ...turnCtx };
              return res.toolCalls.map((tu) => writeMemory(tu, unsaved.includes(tu), port, ctx));
            });
            const shown: HeldWrites["shown"] = { role: "tool", results: foreseen.map(({ callId, name, content }) => ({ callId, name, content })) };
            request.steps.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls }, shown);
            const done = kept().then((ok) => (ok ? res.toolCalls.map((tu) => writeMemory(tu, unsaved.includes(tu), port, turnCtx)) : undefined));
            background(done, "brain");
            held = { foreseen, shown, done };
            request.rounds++;
            if (request.rounds >= roundBackstop) requestTools = false;
            continue;
          }

          if (!res.toolCalls.every((tu) => onlyReads(tu.name)) && !(await kept())) {
            tapText?.({ type: "done" });
            return takenBack();
          }
          request.steps.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
          const connectorCalls = res.toolCalls.map((tu) =>
            connectorTurn?.handles(tu.name) ? connectorTurn.dispatch(tu.name, tu.input) : undefined,
          );
          const results: Array<{ callId: string; name: string; content: string; summary?: string }> = [];
          for (const [i, tu] of res.toolCalls.entries()) {
            const connectorResult = connectorCalls[i];
            if (connectorResult) {
              results.push({ callId: tu.id, name: tu.name, content: await unlessAborted(connectorResult, phraseWentOn.signal) });
              sawOutsideText();
              continue;
            }
            if (enginePort?.handles(tu.name) && engineTools.some((t) => t.name === tu.name)) {
              const r = await unlessAborted(enginePort.call(tu.name, tu.input, engineTurn), phraseWentOn.signal);
              if (r.untrusted) sawOutsideText();
              results.push({ callId: tu.id, name: tu.name, content: r.content, ...(r.summary === undefined ? {} : { summary: r.summary }) });
              continue;
            }
            if (!port || !turnCtx) {
              results.push({ callId: tu.id, name: tu.name, content: refusal("unknown tool") });
              continue;
            }
            if (tu.name !== "memory_search") {
              const write = writeMemory(tu, unsaved.includes(tu), port, turnCtx);
              noteWrite(write);
              results.push({ callId: tu.id, name: tu.name, content: write.content });
              continue;
            }
            const result = await dispatchSearch(tu.input, port, turnCtx);
            sawOutsideText();
            const { scope, query } = searchDebugFields(tu.input);
            memDebug("search", {
              threadId: turnCtx.threadId,
              scope,
              queryLen: query.length,
              ...(result.ok && result.action === "search"
                ? { resultCount: result.results.length, withheldCount: result.results.filter((r) => r.withheld).length }
                : { resultCount: 0, ...(result.ok ? {} : { refused: result.code }) }),
            });
            record.noteMemory(tu.id, tu.name, tu.input, result);
            results.push({ callId: tu.id, name: tu.name, content: serializeToolResult(result) });
          }
          request.steps.push({ role: "tool", results: results.map(({ callId, name, content }) => ({ callId, name, content })) });
          record.noteResults(results);

          request.rounds++;
          if (request.rounds >= roundBackstop) requestTools = false;
        }
      } catch (err: unknown) {
        if (phraseWentOn.signal.aborted) {
          tapText?.({ type: "done" });
          return takenBack();
        }
        console.error(`[${opts.id}] unexpected error:`, err instanceof Error ? `${err.name}: ${err.message}` : err);
        tapText?.({ type: "done" });
        if ((await settleHeld()) === "taken back") return takenBack();
        if (!toCorrect) return fail("provider unavailable");
        replyText = MEMORY_CORRECTION_TEXT;
      }
      tapText?.({ type: "done" });
      if (!(await kept())) return takenBack();

      const marked = takeMemoryMarks(replyText, facts.length);
      const ordinalMap = state?.memoryActionSlice?.ordinalMap;
      const recalled = (marked.used ? markedOrdinals(replyText, facts.length) : []).flatMap((n) => {
        const id = ordinalMap?.get(n);
        return id === undefined ? [] : [id];
      });
      replyText = marked.text;
      if (!replyText) replyText = EMPTY_REPLY_FALLBACK_TEXT;
      replyText += offered.notice();

      const textEnvelopes = formatShowTextEnvelopes(client_session_id, session_id, call_id, replyText);
      if (!textEnvelopes) {
        return fail("show_text args validation failed");
      }
      const shownApp = await connectorTurn?.showApp();
      const close =
        engineTurn.closeWindow === true && shownApp === undefined && !engineTurn.untrustedSeen && engineTurn.used.size === 1;
      const outbound = withShowApp(close ? withCloseReason(textEnvelopes) : textEnvelopes, session_id, shownApp);
      connectorTurn?.settleApproval(shownApp);

      const nextState: ProviderSessionState = {
        phase: "done",
        session_id,
        messages: [...messages, {
          role: "assistant",
          content: replyText,
          ...record.fields(),
          ...(recalled.length > 0 ? { recalled } : {}),
        }],
      };
      outside.kept();
      return { ok: true, nextState, outbound: withoutEarlyAck(outbound), finalText: replyText, modelCalls, ...(marked.used ? { usedMemory: true } : {}) };
    },
  };
}
