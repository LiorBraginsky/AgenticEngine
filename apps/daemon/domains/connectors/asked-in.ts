import { WentToWindow } from "@agentic/contracts";
import { wrapResultText } from "./results.js";
import { AT_WORK, WENT_AWAY } from "./work-tools.js";

export class AskedIn {
  private first: { app: string; window: number } | undefined;
  private isToTell = false;

  takeMaySayWhere(): boolean {
    const may = this.isToTell;
    this.isToTell = false;
    return may;
  }

  after(result: unknown): string | undefined {
    const moved = WentToWindow.safeParse(result).data?._meta.engine.moved;
    if (!moved) return undefined;
    this.first ??= moved.from;
    const { app, window } = this.first;
    this.isToTell = moved.to?.window !== window;
    if (!this.isToTell) return undefined;
    return `${moved.to?.app === app ? "another window of " : ""}${JSON.stringify(app)}`;
  }
}

export const wrapAfterMove = (connectorName: string, { text, isError }: { text: string; isError: boolean }, wasInFront: string): string =>
  wrapResultText(connectorName, { text: `In front when the user asked: ${wasInFront}.\n${text}`, isError }, `${AT_WORK} ${WENT_AWAY}`);
