const THREADS_MAX = 50;

interface Reads {
  now: boolean;
  before: boolean;
}

export class OutsideText {
  private readonly threads = new Map<string, Reads>();

  turnStarted(threadId: string | undefined, hasHistory: boolean): boolean {
    if (threadId === undefined) return hasHistory;
    const before = this.threads.get(threadId)?.now ?? hasHistory;
    this.threads.delete(threadId);
    this.threads.set(threadId, { now: false, before });
    while (this.threads.size > THREADS_MAX) this.threads.delete(this.threads.keys().next().value!);
    return before;
  }

  read(threadId: string | undefined): void {
    const t = threadId === undefined ? undefined : this.threads.get(threadId);
    if (t) t.now = true;
  }

  turnDropped(threadId: string | undefined): void {
    const t = threadId === undefined ? undefined : this.threads.get(threadId);
    if (t) t.now ||= t.before;
  }
}
