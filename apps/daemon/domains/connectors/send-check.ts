import { z } from "zod";
import { LookedAtFinal, type PressLook, type SeenPlace } from "@agentic/contracts";
import type { SendPlace } from "./approvals.js";
import { likelyPlace, type AskedFor, type Judged, type UserWords } from "./asked.js";
import type { ApprovedCall, ApprovedCallOutcome, NextSend } from "./connector-plane.js";
import { LOOK_FINAL, LOOKS_UP, OPENS } from "./helper-tools.js";
import type { ConnectorManager } from "./manager.js";
import { resultText } from "./results.js";
import { Texts, type Written } from "./texts.js";
import type { Work } from "./work.js";

const Where = z.object({ app: z.string().catch(""), name: z.string().catch(""), window: z.string().catch(""), text: z.string().catch(""), replace: z.boolean().catch(false), old_text: z.string().catch("") });
const REPLACED_SHOWN = 200;
const whereIn = (call: ApprovedCall): z.infer<typeof Where> => Where.parse(call.arguments);
const writtenIn = (call: ApprovedCall): Written | undefined => {
  const { app, name, text, replace, old_text } = whereIn(call);
  return text === "" ? undefined : { app, field: name, text, ...(replace ? { in_place_of_all_before: true as const } : {}), ...(old_text === "" ? {} : { in_place_of: old_text.length > REPLACED_SHOWN ? `${old_text.slice(0, REPLACED_SHOWN)}…` : old_text }) };
};
type SoFar = ReturnType<Texts["soFar"]>;
const printOf = ({ look, lines, holds }: SeenPlace, place: SendPlace | undefined): string => JSON.stringify(place ? [place.id, lines.some(({ id }) => id === place.id), holds] : [look, lines, holds]);
const keyOf = (call: ApprovedCall): string => JSON.stringify([call.threadId ?? null, call.connectorId]);

export type WhatItDoes = (look: PressLook, lines: readonly string[]) => Promise<{ does: "safe" | "final" } | { does: "sends"; line?: string }>;

export interface Questions {
  whatItDoes: WhatItDoes;
  askedFor: AskedFor | undefined;
  said: UserWords | undefined;
}

interface Asks {
  likely: string | undefined;
  early: Promise<boolean> | undefined;
  told: ReturnType<WhatItDoes>;
}

interface Expected {
  typing: ApprovedCall;
  send: ApprovedCall;
  questions: Questions;
}

const about = ({ look, lines, holds }: SeenPlace, { wrote, opened, sent_already }: SoFar): string => JSON.stringify([look, lines, holds, wrote.map(({ app, field, text }) => [app, field, text]), opened, sent_already]);

export interface SendCheckOpts {
  connectors: Pick<ConnectorManager, "callChecked">;
  work: Work;
  now: () => number;
}

export class SendCheck {
  private readonly texts: Texts;
  private readonly unsettled = new Set<string>();
  private expected: Expected | undefined;
  private foreseen: { about: string; said: UserWords | undefined; asks: Asks } | undefined;

  constructor(private readonly o: SendCheckOpts) {
    this.texts = new Texts(o.now);
  }

  expects(typing: ApprovedCall, { toolName, arguments: args }: NextSend, questions: Questions): void {
    this.foreseen = undefined;
    this.expected = { typing, send: { ...typing, toolName, arguments: args }, questions };
  }

  expectsNothing(): void {
    this.expected = undefined;
  }

  foresaw(connectorId: string, at: SeenPlace): void {
    const { typing, send, questions } = this.expected ?? {};
    if (!typing || !send || !questions || typing.connectorId !== connectorId) return;
    this.expected = undefined;
    const before = this.texts.soFar(keyOf(send), whereIn(send).app, writtenIn(typing));
    const asks = this.ask(at, before, questions);
    asks.told.catch(() => undefined);
    this.foreseen = { about: about(at, before), said: questions.said, asks };
  }

  private wanted(at: SeenPlace, does: "safe" | "sends", to: string, { wrote, opened, sent_already }: SoFar, { askedFor, said }: Questions): Promise<boolean> {
    const { app, window, page, name } = at.look;
    return said === undefined || !askedFor ? Promise.resolve(false) : askedFor.sending(said, { app, window, page, press: name, does, to, field_holds: at.holds, wrote, opened, sent_already }).then((yes) => yes === true);
  }

  private ask(at: SeenPlace, before: SoFar, questions: Questions): Asks {
    const lines = at.lines.map(({ text }) => text);
    const likely = questions.said && likelyPlace(lines, questions.said.now, { app: at.look.app, ...before });
    const early = likely === undefined ? undefined : this.wanted(at, "sends", likely, before, questions).catch(() => false);
    return { likely, early, told: questions.whatItDoes(at.look, lines) };
  }

  judge(call: ApprovedCall, deadlineMs: number, questions: Questions): Promise<Judged> {
    return this.o.work.during(call.threadId, call.connectorId, async () => {
      const startedAt = this.o.now();
      const at = await this.look(call, deadlineMs);
      if ("refused" in at) return call.inPlan ? { does: "stops", told: at.refused } : { card: "final" };
      const { said } = questions;
      const known = () => this.texts.soFar(keyOf(call), whereIn(call).app, writtenIn(call));
      const before = known();
      const kept = this.foreseen;
      this.foreseen = undefined;
      const isKept = kept !== undefined && kept.said === said && kept.about === about(at, before);
      const { likely, early, told: answer } = isKept ? kept.asks : this.ask(at, before, questions);
      const told = await answer;
      const named = told.does === "sends" ? at.lines.find(({ text }) => text === told.line) : undefined;
      const place: SendPlace | undefined = named && { id: named.id, line: named.text };
      const now = known();
      const { wrote, sent_already } = now;
      const texts = JSON.stringify(wrote.map(({ text }) => text));
      const again = place !== undefined && wrote.length > 0 && sent_already.some((sent) => sent.to === place.line && JSON.stringify(sent.wrote.map(({ text }) => text)) === texts);
      const foreseen = early !== undefined && told.does === "sends" && place?.line === likely && JSON.stringify(now) === JSON.stringify(before);
      const asked = async (does: "safe" | "sends"): Promise<boolean> => !again && (await (foreseen ? early : this.wanted(at, does, place?.line ?? "", now, questions)));
      const moved = place === undefined && this.unsettled.has(keyOf(call));
      const cleared = told.does !== "final" && !moved && said !== undefined && ((told.does === "safe" && wrote.length === 0) || (await asked(told.does)));
      const why = moved ? "window_moved" : again ? "sent_before" : "not_asked";
      console.log(`[connectors] ${call.connectorId}/${call.toolName} looked at: ${told.does}${place ? " in a chat" : ""}${foreseen ? ", as foreseen" : ""}${isKept ? ", asked while typing" : ""}, ${cleared ? "no card" : told.does === "final" ? "asks the person" : `asks the person: ${why}`} ${this.o.now() - startedAt} ms`);
      if (told.does === "final") return { card: "final", looked: true };
      if (!cleared) return { card: "send", does: told.does, place, why };
      return told.does === "safe" ? { does: "safe" } : { does: "sends", place, seen: printOf(at, place) };
    });
  }

  async hasMoved(call: ApprovedCall, deadlineMs: number): Promise<boolean> {
    const since = this.o.work.mark();
    const at = await this.look(call, deadlineMs);
    const isAsSeen = !("refused" in at) && printOf(at, call.place) === call.seen && !since.saidMore() && !since.beganToSpeak();
    if (!isAsSeen && !call.place) this.unsettled.add(keyOf(call));
    return !isAsSeen;
  }

  ran(call: ApprovedCall, done: ApprovedCallOutcome): void {
    if (done.ok ? resultText(done.result).isError : done.error !== "call_failed") return;
    const key = keyOf(call);
    const written = writtenIn(call);
    if (written) this.texts.wrote(key, written);
    const { app, name, window } = whereIn(call);
    if (call.toolName === LOOKS_UP) this.texts.lookedUp(key, app, name);
    if (OPENS.has(call.toolName) && !call.sends) this.texts.opened(key, app, name || window);
    if (call.sends) this.texts.wereSent(key, app, call.place?.line ?? "");
  }

  newRequest(threadId: string, afterNo: boolean): void {
    this.texts.newRequest(threadId, afterNo);
    if (!afterNo) this.unsettled.clear();
  }

  private async look(call: ApprovedCall, deadlineMs: number): Promise<SeenPlace | { refused: unknown }> {
    const seen = await this.o.connectors.callChecked(call.connectorId, LOOK_FINAL, call.arguments, { allowAsk: true, deadlineMs, instance: call.connectorInstance ?? null, ...(call.inPlan ? { inPlan: true } : {}) });
    if (!seen.ok) return { refused: undefined };
    return LookedAtFinal.safeParse(seen.result).data?._meta.engine ?? { refused: seen.result };
  }
}
