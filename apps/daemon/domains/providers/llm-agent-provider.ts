import { goesOnByItself } from "@agentic/contracts";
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
import { SaidByUser } from "./asked-for.js";
import { renderActionSection } from "./action-record.js";
import { problemOf } from "./answer-problem.js";
import { HistoryBudget } from "./history-cut.js";
import { TurnRequest } from "./turn-request.js";
import { FromFirstWord, isWordless, stepsToAskAgain, type ModelAnswer } from "./wordless.js";
import { ConnectorOffers } from "./offered-connectors.js";
import { OutsideText, type OutsideTurn } from "./outside-text.js";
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
} from "../memory/index.js";
import { Unsaid, WORK_INTERRUPTED_TEXT } from "./unsaid.js";
import { dispatchSearch, dispatchTool, inPersonWords } from "./memory-calls.js";
import { TurnRecord } from "./turn-record.js";
import { actionInputText, buildMemoryToolsParam, MEMORY_ACTION_TOOLS, searchDebugFields, serializeToolResult } from "./memory-action-tools.js";
import { CHOOSE_MODEL_AGAIN, complete, type ModelClient, type ModelMessage, type ModelToolCall } from "../models/index.js";
import { answerNow, ConnectorTurn, ConnectorTurnBudget, goOnAfter, refusal, withSpokenOutcome, type ConnectorToolPort } from "../connectors/index.js";
import { ReadAhead } from "./read-ahead.js";
import { yesOrNo } from "./yes-or-no.js";
import { claimCheck, withNothingRan } from "./empty-claim.js";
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
  rules?: () => string;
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
      const fixedSystemText = sections([basePrompt, renderRules(opts.rules ?? (() => "")), renderToday(opts.clock ?? systemClock)]);
      const lastingSystemText = sections([fixedSystemText, renderMemorySection(facts.slice(0, lastingCount)), renderPageSection(state?.page ?? [])]);
      const replyLanguage = inbound.trigger === "user" || goesOn ? renderReplyLanguage(await hooks?.language?.()) : "";
      const systemPromptText = sections([lastingSystemText, replyLanguage, engineSection, renderThisTurn(model.ref, input, inbound.trigger === "external" && !goesOn, enginePort !== undefined, hooks?.speechModels?.()), notDone([]) ?? "", renderRecordsSection(state?.records ?? []), actionSection, memorySection]);
      const connectorBudget = connectorPort ? new ConnectorTurnBudget() : undefined;
      if (answersCard && !(await kept())) return takenBack();
      const words = inbound.trigger === "user" ? { said: afterUnknown ? "" : inbound.text ?? "" } : goesOn ? "card" : "none";
      const answer = gate && connectorBudget ? await answerNow(gate, hooks?.threadId, words, yesOrNo(model), connectorBudget.remaining(), hooks?.spokenFrom?.(), hooks?.onTools) : undefined;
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
      const offered = connectorOffers.open(connectorTurn, userMessage.content, conversation);
      const engineTools = enginePort?.tools() ?? [];
      const memoryTools = useMemory ? buildMemoryToolsParam(includeSearch, factsAtStart !== "off") : [];
      const roundBackstop = (): number =>
        MEMORY_ACTIONS_MAX_PER_TURN +
        MEMORY_SEARCH_MAX_PER_TURN +
        (connectorTurn && offered.tools.length > 0 ? connectorTurn.maxCalls : 0) +
        (engineTools.length > 0 ? ENGINE_CALLS_MAX_PER_TURN : 0);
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

      const past = conversation.map((m) => (m.role === "assistant" ? { ...m, content: enginePort?.withoutMarks?.(m.content) ?? m.content } : m));
      const asked = !answer ? userMessage.content : goesOn && answer.kind !== "open" ? goOnAfter(answer) : withSpokenOutcome(userMessage.content, answer);
      const shown = goesOn ? undefined : await enginePort?.readAhead?.(engineTurn);
      const ahead = new ReadAhead(shown !== undefined ? { text: shown } : goesOn || engineTurn.untrustedSeen ? undefined : await connectorTurn?.readyWindow(), asked, () => sawOutsideText("window"));
      const request = new TurnRequest({ systemText: systemPromptText, fixedSystemChars: fixedSystemText.length, lastingSystemChars: lastingSystemText.length, conversation: past, asked: ahead.question, offered, memoryTools, engineTools }, historyBudget);
      let replyText = "";
      const record = new TurnRecord(turnCtx?.ordinalMap ?? new Map(), connectorTurn);
      if (settled && settled.kind !== "declined") record.noteApproved(settled.approval, settled.kind === "ran" && settled.toolFailed !== true);
      let requestTools = true;
      const checkClaim = inbound.trigger === "user" && settled === undefined ? claimCheck(model) : undefined;
      let claimHeard = false;
      const claimsUnrun = async (res: ModelAnswer): Promise<boolean> =>
        checkClaim !== undefined && requestTools && request.tools.length > 0 && res.stopReason === "end" && res.toolCalls.length === 0 && request.called.length === 0 &&
        (await checkClaim(userMessage.content, res.text, phraseWentOn.signal));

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
      const didWork = (): boolean => connectorTurn?.atWork === true && (request.rounds > 0 || settled?.kind === "ran" || settled?.kind === "failed");
      if (hooks?.turnKept) background(kept().then((ok) => { if (!ok) phraseWentOn.abort(); }), "brain");
      try {
        for (;;) {
          modelCalls++;
          const working = connectorTurn?.atWork === true;
          const maySayWhere = connectorTurn?.takeMaySayWhere() === true;
          const quiet = working && !maySayWhere;
          let streamed = false;
          const useTools = request.tools.length > 0;
          const toCheck = request.askedAgain ? undefined : notDone(request.called);
          const holdReply = claimHeard && request.called.length === 0;
          const words = tapText && !quiet ? new FromFirstWord((text) => { streamed = true; tapText({ type: "delta", text }); }, toCheck !== undefined || holdReply || ahead.waiting !== undefined) : undefined;
          const { waiting } = ahead;
          let answering = true;
          if (waiting && toCheck === undefined && !holdReply) background(waiting.answer.then((yes) => { if (yes && answering && !phraseWentOn.signal.aborted) words?.release(); }), "brain");
          const answered = await complete(model, request.toModel(requestTools), waiting ? AbortSignal.any([phraseWentOn.signal, waiting.unwanted]) : phraseWentOn.signal, words && ((delta) => words.add(delta))).catch((err: unknown) => {
            if (waiting?.unwanted.aborted) return undefined;
            throw err;
          }).finally(() => void (answering = false));
          if (!answered || (waiting && !answered.ok && waiting.unwanted.aborted)) {
            ahead.leaveOut();
            continue;
          }
          if (answered.ok && !(await unlessAborted(ahead.wasAskedFor(), phraseWentOn.signal))) continue;
          let res = answered;

          if (phraseWentOn.signal.aborted) {
            tapText?.({ type: "done" });
            return takenBack();
          }
          const first = request.firstReplyInsteadOf(res, streamed);
          if (first) words?.goBackTo(first.text);
          res = first ?? res;
          if (!res.ok && !streamed && (res.kind === "too_long" || res.kind === "bad_request") && ((res.kind === "too_long" && ahead.leaveOut()) || request.sendLess(res.kind))) continue;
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
            if (request.unrunClaim !== undefined) {
              replyText = withNothingRan(request.unrunClaim);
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
            return fail(res.detail, problemOf(res.kind, model.ref.local));
          }

          request.accepted();
          if (request.unrunClaim !== undefined && (isWordless(res) || (await claimsUnrun(res)))) {
            replyText = withNothingRan(request.unrunClaim);
            break;
          }
          if (!didWork() && request.askAgain(res, settled !== undefined && settled.kind !== "declined", toCheck)) continue;
          if (!holdReply) words?.flush();
          const lastRound = !useTools || !requestTools || res.stopReason !== "tool_use" || res.toolCalls.length === 0;
          const unsaved = res.toolCalls.filter(switchedOff);
          const silent = working && lastRound && (res.text === "" || isWordless(res));
          if (silent && requestTools) {
            request.steps.push(...stepsToAskAgain(res, didWork()));
            requestTools = false;
            continue;
          }
          const text = unsaid.textOf({ said: silent ? "" : res.text, quiet: quiet || silent, last: lastRound }) || (lastRound && didWork() ? unsaid.interrupted() : "");
          tapText?.(
            lastRound
              ? { type: "round_end", toolUse: false }
              : { type: "round_end", toolUse: true, tools: res.toolCalls.filter((tu) => !unsaved.includes(tu)).map((tu) => tu.name), ...(unsaved.length > 0 ? { unsaved: true as const } : {}) },
          );
          if (request.mayAskToAct && lastRound && (await claimsUnrun(res))) {
            claimHeard = true;
            if (!ahead.leaveOut()) request.askToAct(res);
            continue;
          }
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
            request.steps.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls }, shown);
            const done = kept().then((ok) => (ok ? res.toolCalls.map((tu) => writeMemory(tu, unsaved.includes(tu), port, turnCtx)) : undefined));
            background(done, "brain");
            held = { foreseen, shown, done };
            request.rounds++;
            if (request.rounds >= roundBackstop()) requestTools = false;
            continue;
          }

          if (!res.toolCalls.every((tu) => onlyReads(tu.name)) && !(await kept())) {
            tapText?.({ type: "done" });
            return takenBack();
          }
          request.steps.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
          hooks?.onTools?.(true);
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
              results.push({ callId: tu.id, name: tu.name, content: r.content, summary: r.summary });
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
          hooks?.onTools?.(false);
          request.steps.push({ role: "tool", results: results.map(({ callId, name, content }) => ({ callId, name, content })) });
          record.noteResults(results);

          const [only, ...others] = res.toolCalls;
          const lastWords = !toCorrect && only && others.length === 0 && connectorTurn?.describe(only.name)?.runsSteps ? connectorTurn.lastWords : undefined;
          if (lastWords) {
            replyText = unsaid.textOf({ said: lastWords, quiet: true, last: true });
            tapText?.({ type: "round_end", toolUse: false });
            break;
          }
          request.rounds++;
          if (request.rounds >= roundBackstop() || connectorTurn?.overtaken) requestTools = false;
        }
      } catch (err: unknown) {
        if (phraseWentOn.signal.aborted) {
          tapText?.({ type: "done" });
          return takenBack();
        }
        console.error(`[${opts.id}] unexpected error:`, err instanceof Error ? `${err.name}: ${err.message}` : err);
        tapText?.({ type: "done" });
        if ((await settleHeld()) === "taken back") return takenBack();
        if (!toCorrect && request.unrunClaim === undefined && !didWork()) return fail("provider unavailable");
        replyText = toCorrect ? MEMORY_CORRECTION_TEXT : request.unrunClaim === undefined ? WORK_INTERRUPTED_TEXT : withNothingRan(request.unrunClaim);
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
      replyText += offered.notice();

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
