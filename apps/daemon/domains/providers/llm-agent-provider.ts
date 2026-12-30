import { goesOnByItself } from "@agentic/contracts";
import { background } from "@agentic/kernel";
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
import { SaidByUser } from "./asked-for.js";
import { inTurns, takeUnanswered } from "./in-turns.js";
import { renderActionSection } from "./action-record.js";
import { OutsideText, type OutsideTurn } from "./outside-text.js";
import { personWords } from "./person-words.js";
import { composeSystemPrompt, renderRules, type AutomaticFacts } from "./system-prompt.js";
import { renderReplyLanguage, renderThisTurn } from "./this-turn.js";
import { renderToday, systemClock, type Clock } from "./today.js";
import { markedOrdinals, renderMemorySection, splitRemembered, takeMemoryMarks } from "./memory-block.js";
import {
  memDebug,
  MEMORY_ACTIONS_MAX_PER_TURN,
  MEMORY_SEARCH_MAX_PER_TURN,
  type MemoryActionPort,
  type MemoryActionResult,
  type MemoryActionTurnContext,
} from "../memory/index.js";
import { Unsaid, WORK_INTERRUPTED_TEXT } from "./unsaid.js";
import { TurnRecord } from "./turn-record.js";
import { actionInputText, buildMemoryToolsParam, MEMORY_ACTION_TOOLS, searchDebugFields, serializeToolResult } from "./memory-action-tools.js";
import { CHOOSE_MODEL_AGAIN, complete, type ModelClient, type ModelMessage, type ModelToolCall } from "../models/index.js";
import { answerNow, ConnectorTurn, ConnectorTurnBudget, goOnAfter, refusal, withSpokenOutcome, type ConnectorToolPort } from "../connectors/index.js";
import { ReadAhead } from "./read-ahead.js";
import { yesOrNo } from "./yes-or-no.js";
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

export function formatErrorEnd(ids: { client_session_id: string | undefined; session_id: string }): Envelope[] {
  const { client_session_id, session_id } = ids;
  return [
    { type: "session_ack", session_id, client_session_id },
    { type: "session_end", session_id, reason: "error" },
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
    return { ok: true, action: "search", results: [] };
  }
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
  const said = new SaidByUser();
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
      const goesOn = goesOnByItself(inbound);
      const messages: SessionMessage[] = goesOn ? [...priorMessages] : [...priorMessages, userMessage];

      const doneState: ProviderSessionState = { phase: "done", session_id, messages };

      const ackedEarly = hooks?.emitEarly !== undefined;
      hooks?.emitEarly?.({ type: "session_ack", session_id, client_session_id });
      const withoutEarlyAck = (envs: Envelope[]): Envelope[] =>
        ackedEarly ? envs.filter((e) => e.type !== "session_ack") : envs;

      let connectorTurn: ConnectorTurn | undefined = undefined;
      let outsideTurn: OutsideTurn | undefined = undefined;
      let modelCalls = 0;
      const fail = (detail: string): ProviderResult => {
        connectorTurn?.abandon();
        outsideTurn?.dropped();
        const error: ProviderError = { kind: "provider_failure", detail };
        return {
          ok: false,
          error,
          nextState: doneState,
          outbound: withoutEarlyAck(formatErrorEnd({ client_session_id, session_id })),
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
      const input = inbound.trigger === "cron" ? undefined : await hooks?.input?.();
      const gate = connectorPort?.approvals;
      const answersCard = hooks?.threadId !== undefined && gate?.pending.forThread(hooks.threadId).some((ap) => ap.cardShownAt !== undefined);
      const sections = (parts: string[]): string => parts.filter((x) => x.length > 0).join("\n\n");
      const fixedSystemText = sections([basePrompt, renderRules(opts.rules ?? (() => [])), renderToday(opts.clock ?? systemClock)]);
      const lastingSystemText = sections([fixedSystemText, renderMemorySection(facts.slice(0, lastingCount))]);
      const replyLanguage = inbound.trigger === "user" || goesOn ? renderReplyLanguage(await hooks?.language?.()) : "";
      const systemPromptText = sections([lastingSystemText, replyLanguage, engineSection, renderThisTurn(model.ref, input, inbound.trigger === "external" && !goesOn), actionSection, memorySection]);
      const connectorBudget = connectorPort ? new ConnectorTurnBudget() : undefined;
      if (answersCard && !(await kept())) return takenBack();
      const words = inbound.trigger === "user" ? { said: afterUnknown ? "" : inbound.text ?? "" } : goesOn ? "card" : "none";
      const answer = gate && connectorBudget ? await answerNow(gate, hooks?.threadId, words, yesOrNo(model), connectorBudget.remaining(), hooks?.spokenFrom?.()) : undefined;
      if (goesOn && !answer) return takenBack();
      const settled = answer?.kind === "open" ? undefined : answer;
      if (settled) console.log(`[connectors] approval ${settled.kind}: ${settled.approval.connectorId}/${settled.approval.toolName}`);
      connectorTurn = connectorPort
        ? await ConnectorTurn.open(connectorPort, {
            reservedToolNames: Object.keys(MEMORY_ACTION_TOOLS),
            goesOn: settled !== undefined,
            asked: goesOn || (inbound.trigger === "user" && userMessage.content !== ""),
            said: said.words(hooks?.threadId, goesOn ? undefined : { text: inbound.trigger === "user" ? userMessage.content : "" }, conversation, { afterUnknown, answered: settled !== undefined && settled.kind !== "declined" }),
            ...(connectorBudget ? { budget: connectorBudget } : {}),
            ...(hooks?.threadId !== undefined ? { threadId: hooks.threadId } : {}),
          })
        : undefined;
      const connectorTools = connectorTurn?.tools ?? [];
      const engineTools = enginePort?.tools() ?? [];
      const useTools = useMemory || connectorTools.length > 0 || engineTools.length > 0;
      const toolsParam = [...(useMemory ? buildMemoryToolsParam(includeSearch, factsAtStart !== "off") : []), ...connectorTools, ...engineTools];
      const roundBackstop = (): number =>
        MEMORY_ACTIONS_MAX_PER_TURN + MEMORY_SEARCH_MAX_PER_TURN + (connectorTurn && connectorTools.length > 0 ? connectorTurn.maxCalls : 0) + (engineTools.length > 0 ? ENGINE_CALLS_MAX_PER_TURN : 0);
      const engineTurn: EngineToolTurn = {
        model,
        untrustedSeen: settled !== undefined,
        used: new Set(),
        onlyOwnWords: inbound.trigger === "user" && enginePort !== undefined && lastReplyOwnWords(conversation, enginePort),
        said: inbound.trigger === "user" ? userMessage.content : "",
        outsideBefore: outside.before || afterUnknown,
        ...(goesOn && settled?.kind === "ran" && settled.approval.kind === "turn_on" ? { turnedOn: settled.approval.toolName } : {}),
        ...(hooks?.clientSessionId !== undefined ? { clientSessionId: hooks.clientSessionId } : {}),
        ...(hooks?.threadId !== undefined ? { threadId: hooks.threadId } : {}),
      };
      const sawOutsideText = (from: "elsewhere" | "window" = "elsewhere"): void => {
        engineTurn.untrustedSeen = true;
        outside.read();
        if (from === "elsewhere") connectorTurn?.sawOutsideText();
      };
      if (settled) sawOutsideText(settled.approval.kind === undefined ? "elsewhere" : "window");
      const slice = state?.memoryActionSlice;
      const turnCtx: MemoryActionTurnContext | undefined = useMemory
        ? { threadId: slice?.threadId ?? "", ordinalMap: slice?.ordinalMap ?? new Map(), actionsUsed: 0, searchesUsed: 0 }
        : undefined;

      const past = inTurns(conversation.map((m) => (m.role === "assistant" ? { ...m, content: enginePort?.withoutMarks?.(m.content) ?? m.content } : m)));
      const asked = takeUnanswered(past, !answer ? userMessage.content : goesOn && answer.kind !== "open" ? goOnAfter(answer) : withSpokenOutcome(userMessage.content, answer));
      const ahead = new ReadAhead(goesOn ? undefined : await enginePort?.readAhead?.(engineTurn), asked, () => sawOutsideText("window"));
      const convo: ModelMessage[] = [...past, ahead.question];
      let replyText = "";
      const record = new TurnRecord(turnCtx?.ordinalMap ?? new Map(), connectorTurn);
      if (settled && settled.kind !== "declined") record.noteApproved(settled.approval.connectorName, settled.approval.toolName, settled.kind === "ran");
      let rounds = 0;
      let requestTools = useTools;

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
      const unsaid = new Unsaid((text) => tapText?.({ type: "delta", text }));
      const didWork = (): boolean => connectorTurn?.atWork === true && (rounds > 0 || settled?.kind === "ran" || settled?.kind === "failed");
      if (hooks?.turnKept) background(kept().then((ok) => { if (!ok) phraseWentOn.abort(); }), "brain");
      try {
        for (;;) {
          modelCalls++;
          const quiet = connectorTurn?.atWork === true;
          const res = await complete(
            model,
            {
              system: systemPromptText,
              cacheSystem: true,
              fixedSystemChars: fixedSystemText.length,
              lastingSystemChars: lastingSystemText.length,
              cacheMessages: true,
              messages: convo,
              ...(useTools ? { tools: toolsParam } : {}),
              ...(useTools && !requestTools ? { toolChoice: "none" as const } : {}),
              maxTokens: useTools ? 1024 : 512,
            },
            phraseWentOn.signal,
            tapText && !quiet ? (delta) => tapText({ type: "delta", text: delta }) : undefined,
          );

          if (phraseWentOn.signal.aborted) {
            tapText?.({ type: "done" });
            return takenBack();
          }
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
            if (didWork()) {
              replyText = unsaid.interrupted();
              tapText?.({ type: "round_end", toolUse: false });
              break;
            }
            tapText?.({ type: "done" });
            return fail(res.detail);
          }

          const lastRound = !requestTools || res.stopReason !== "tool_use" || res.toolCalls.length === 0;
          const unsaved = res.toolCalls.filter(switchedOff);
          if (quiet && lastRound && requestTools && res.text === "") {
            requestTools = false;
            continue;
          }
          const text = unsaid.textOf({ said: res.text, quiet, last: lastRound });
          tapText?.(
            lastRound
              ? { type: "round_end", toolUse: false }
              : { type: "round_end", toolUse: true, tools: res.toolCalls.filter((tu) => !unsaved.includes(tu)).map((tu) => tu.name), ...(unsaved.length > 0 ? { unsaved: true as const } : {}) },
          );
          if (ahead.mustRepeatWithout(lastRound ? [] : res.toolCalls, onlyReads)) continue;
          const heldWrites = await settleHeld();
          if (heldWrites === "taken back") {
            tapText?.({ type: "done" });
            return takenBack();
          }
          if (lastRound) {
            if (heldWrites === "changed") continue;
            replyText = text;
            break;
          }

          if (port && turnCtx && hooks?.turnKept && res.toolCalls.every((tu) => ENGINE_MEMORY_TOOLS.has(tu.name))) {
            const foreseen = port.rehearse(() => {
              const ctx = { ...turnCtx };
              return res.toolCalls.map((tu) => writeMemory(tu, unsaved.includes(tu), port, ctx));
            });
            const shown: HeldWrites["shown"] = { role: "tool", results: foreseen.map(({ callId, name, content }) => ({ callId, name, content })) };
            convo.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls }, shown);
            const done = kept().then((ok) => (ok ? res.toolCalls.map((tu) => writeMemory(tu, unsaved.includes(tu), port, turnCtx)) : undefined));
            background(done, "brain");
            held = { foreseen, shown, done };
            rounds++;
            if (rounds >= roundBackstop()) requestTools = false;
            continue;
          }

          if (!res.toolCalls.every((tu) => onlyReads(tu.name)) && !(await kept())) {
            tapText?.({ type: "done" });
            return takenBack();
          }
          convo.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
          const connectorCalls = res.toolCalls.map((tu) =>
            connectorTurn?.handles(tu.name) ? connectorTurn.dispatch(tu.name, tu.input) : undefined,
          );
          const results: Array<{ callId: string; name: string; content: string; summary?: string }> = [];
          for (const [i, tu] of res.toolCalls.entries()) {
            const connectorResult = connectorCalls[i];
            if (connectorResult) {
              results.push({ callId: tu.id, name: tu.name, content: await unlessAborted(connectorResult, phraseWentOn.signal) });
              sawOutsideText("window");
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
          convo.push({ role: "tool", results: results.map(({ callId, name, content }) => ({ callId, name, content })) });
          record.noteResults(results);

          rounds++;
          if (rounds >= roundBackstop() || connectorTurn?.overtaken) requestTools = false;
        }
      } catch (err: unknown) {
        if (phraseWentOn.signal.aborted) {
          tapText?.({ type: "done" });
          return takenBack();
        }
        console.error(`[${opts.id}] unexpected error:`, err instanceof Error ? `${err.name}: ${err.message}` : err);
        tapText?.({ type: "done" });
        if ((await settleHeld()) === "taken back") return takenBack();
        if (!toCorrect && !didWork()) return fail("provider unavailable");
        replyText = toCorrect ? MEMORY_CORRECTION_TEXT : WORK_INTERRUPTED_TEXT;
      }
      tapText?.({ type: "done" });
      if (!(await kept())) return takenBack();

      replyText = enginePort?.finishReply?.(replyText, engineTurn) ?? replyText;
      const marked = takeMemoryMarks(replyText, facts.length);
      const ordinalMap = state?.memoryActionSlice?.ordinalMap;
      const recalled = (marked.used ? markedOrdinals(replyText, facts.length) : []).flatMap((n) => {
        const id = ordinalMap?.get(n);
        return id === undefined ? [] : [id];
      });
      replyText = marked.text;
      if (!replyText) replyText = EMPTY_REPLY_FALLBACK_TEXT;

      const textEnvelopes = formatShowTextEnvelopes(client_session_id, session_id, call_id, replyText);
      if (!textEnvelopes) {
        return fail("show_text args validation failed");
      }
      const shownApp = await connectorTurn?.showApp();
      const close =
        engineTurn.closeWindow === true && shownApp === undefined && engineTurn.used.size === 1;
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
