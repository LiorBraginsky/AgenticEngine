export const WORK_INTERRUPTED_TEXT = "The work was interrupted, and I cannot tell how far it got. Please check the window before you ask me to go on.";

export class Unsaid {
  private kept = "";

  constructor(private readonly say: (text: string) => void) {}

  textOf(round: { said: string; quiet: boolean; last: boolean }): string {
    const text = round.said || (round.last ? this.kept : "");
    if (!round.quiet) return text;
    if (!round.last) this.kept = text || this.kept;
    else if (text !== "") this.say(text);
    return text;
  }

  interrupted(): string {
    this.say(WORK_INTERRUPTED_TEXT);
    return WORK_INTERRUPTED_TEXT;
  }
}
