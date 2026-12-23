type Note = () => void;

let note: Note = () => {};
const noted = new Set<string>();

export function noteBackgroundFailures(to: Note): void {
  note = to;
  noted.clear();
}

export function background(work: Promise<unknown> | undefined, area: string): void {
  work?.catch((err: unknown) => {
    console.warn(`[${area}] background work failed: ${err instanceof Error ? err.name : "not an Error"}`);
    if (noted.has(area)) return;
    noted.add(area);
    note();
  });
}
