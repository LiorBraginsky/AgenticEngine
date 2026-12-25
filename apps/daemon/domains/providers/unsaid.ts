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

  beforeFailing(): void {
    if (this.kept !== "") this.say(this.kept);
    this.kept = "";
  }
}
