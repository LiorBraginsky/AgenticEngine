import { z } from "zod";
import { LookedAtFinal, type PressLook } from "@agentic/contracts";
import type { SendPlace } from "./approvals.js";
import { likelyPlace, type AskedFor, type Judged, type UserWords } from "./asked.js";
import type { ApprovedCall, ApprovedCallOutcome } from "./connector-plane.js";
import { LOOK_FINAL, LOOKS_UP, OPENS } from "./helper-tools.js";
import type { ConnectorManager } from "./manager.js";
import { resultText } from "./results.js";
import { Texts, type Written } from "./texts.js";
import type { Work } from "./work.js";

const Where = z.object({ app: z.string().catch(""), name: z.string().catch(""), window: z.string().catch(""), text: z.string().catch(""), replace: z.boolean().catch(false) });
const whereIn = (call: ApprovedCall): z.infer<typeof Where> => Where.parse(call.arguments);
const writtenIn = (call: ApprovedCall): Written | undefined => {
  const { app, name, text, replace } = whereIn(call);
  return text === "" ? undefined : { app, field: name, text, ...(replace ? { in_place_of_all_before: true as const } : {}) };
};
type SeenPlace = LookedAtFinal["_meta"]["engine"];
const printOf = ({ look, lines, holds }: SeenPlace, place: SendPlace | undefined): string => JSON.stringify(place ? [place.id, lines.some(({ id }) => id === place.id), holds] : [look, lines, holds]);
const keyOf = (call: ApprovedCall): string => JSON.stringify([call.threadId ?? null, call.connectorId]);

export type WhatItDoes = (look: PressLook, lines: readonly string[]) => Promise<{ does: "safe" | "final" } | { does: "sends"; line?: string }>;

export interface Questions {
  whatItDoes: WhatItDoes;
  askedFor: AskedFor | undefined;
  said: UserWords | undefined;
}

export interface SendCheckOpts {
  connectors: Pick<ConnectorManager, "callChecked">;
  work: Work;
  now: () => number;
}

export class SendCheck {
  private readonly texts: Texts;
  private readonly unsettled = new Set<string>();

  constructor(private readonly o: SendCheckOpts) {
    this.texts = new Texts(o.now);
  }

  judge(call: ApprovedCall, deadlineMs: number, { whatItDoes, askedFor, said }: Questions): Promise<Judged> {
    return this.o.work.during(call.threadId, call.connectorId, async () => {
      const startedAt = this.o.now();
      const at = await this.look(call, deadlineMs);
      if ("refused" in at) return call.inPlan ? { does: "stops", told: at.refused } : { card: "final" };
      const lines = at.lines.map(({ text }) => text);
      const known = () => this.texts.soFar(keyOf(call), whereIn(call).app, writtenIn(call));
      const before = known();
      const { app, window, page, name } = at.look;
      const wanted = async (does: "safe" | "sends", to: string, { wrote, opened, sent_already }: typeof before): Promise<boolean> =>
        said !== undefined && (await askedFor?.sending(said, { app, window, page, press: name, does, to, field_holds: at.holds, wrote, opened, sent_already })) === true;
      const likely = said && likelyPlace(lines, said.now, { app, ...before });
      const early = likely === undefined ? undefined : wanted("sends", likely, before).catch(() => false);
      const told = await whatItDoes(at.look, lines);
      const named = told.does === "sends" ? at.lines.find(({ text }) => text === told.line) : undefined;
      const place: SendPlace | undefined = named && { id: named.id, line: named.text };
      const now = known();
      const { wrote, sent_already } = now;
      const texts = JSON.stringify(wrote.map(({ text }) => text));
      const again = place !== undefined && wrote.length > 0 && sent_already.some((sent) => sent.to === place.line && JSON.stringify(sent.wrote.map(({ text }) => text)) === texts);
      const foreseen = early !== undefined && told.does === "sends" && place?.line === likely && JSON.stringify(now) === JSON.stringify(before);
      const asked = async (does: "safe" | "sends"): Promise<boolean> => !again && (await (foreseen ? early : wanted(does, place?.line ?? "", now)));
      const cleared = told.does !== "final" && (place !== undefined || !this.unsettled.has(keyOf(call))) && said !== undefined && ((told.does === "safe" && wrote.length === 0) || (await asked(told.does)));
      console.log(`[connectors] ${call.connectorId}/${call.toolName} looked at: ${told.does}${place ? " in a chat" : ""}${foreseen ? ", as foreseen" : ""}, ${cleared ? "no card" : "asks the person"} ${this.o.now() - startedAt} ms`);
      if (told.does === "final") return { card: "final", looked: true };
      if (!cleared) return { card: "send", does: told.does, place };
      return told.does === "safe" ? { does: "safe" } : { does: "sends", place, seen: printOf(at, place) };
    });
  }

  async hasMoved(call: ApprovedCall, deadlineMs: number): Promise<boolean> {
    const moved = !(await this.isAsSeen(call, deadlineMs));
    if (moved && !call.place) this.unsettled.add(keyOf(call));
    return moved;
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

  private async isAsSeen(call: ApprovedCall, deadlineMs: number): Promise<boolean> {
    const { turn, heard } = this.o.work;
    const at = await this.look(call, deadlineMs);
    return !("refused" in at) && printOf(at, call.place) === call.seen && this.o.work.turn === turn && this.o.work.heard === heard;
  }

  private async look(call: ApprovedCall, deadlineMs: number): Promise<SeenPlace | { refused: unknown }> {
    const seen = await this.o.connectors.callChecked(call.connectorId, LOOK_FINAL, call.arguments, { allowAsk: true, deadlineMs, instance: call.connectorInstance ?? null, ...(call.inPlan ? { inPlan: true } : {}) });
    if (!seen.ok) return { refused: undefined };
    return LookedAtFinal.safeParse(seen.result).data?._meta.engine ?? { refused: seen.result };
  }
}
