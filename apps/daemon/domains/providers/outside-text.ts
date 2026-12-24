const THREADS_MAX = 50;

export interface OutsideTurn {
  readonly before: boolean;
  read(): void;
  kept(): void;
  dropped(): void;
}

interface Running {
  read: boolean;
  besideRead: boolean;
}

interface Thread {
  last: boolean;
  running: Set<Running>;
}

export class OutsideText {
  private readonly threads = new Map<string, Thread>();

  turnStarted(threadId: string | undefined, hasHistory: boolean): OutsideTurn {
    const thread = this.thread(threadId, hasHistory);
    const turn: Running = { read: false, besideRead: false };
    const before = thread.last || [...thread.running].some((t) => t.read);
    thread.running.add(turn);
    return {
      before,
      read: () => void (turn.read = true),
      kept: () => {
        thread.running.delete(turn);
        thread.last = turn.read || turn.besideRead;
        if (turn.read) for (const other of thread.running) other.besideRead = true;
      },
      dropped: () => {
        thread.running.delete(turn);
        thread.last ||= turn.read;
      },
    };
  }

  private thread(id: string | undefined, hasHistory: boolean): Thread {
    const thread = (id === undefined ? undefined : this.threads.get(id)) ?? { last: hasHistory, running: new Set<Running>() };
    if (id === undefined) return thread;
    this.threads.delete(id);
    this.threads.set(id, thread);
    while (this.threads.size > THREADS_MAX) this.threads.delete(this.threads.keys().next().value!);
    return thread;
  }
}
