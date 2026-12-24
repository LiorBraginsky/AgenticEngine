export class LocalSlot {
  private taken = false;
  private turns = 0;
  private readonly waiting = new Set<() => void>();

  conversationTurn(): () => void {
    this.turns++;
    return this.once(() => this.turns--);
  }

  async acquire(signal: AbortSignal): Promise<(() => void) | undefined> {
    while (!signal.aborted && (this.taken || this.turns > 0)) await this.changed(signal);
    if (signal.aborted) return undefined;
    this.taken = true;
    return this.once(() => {
      this.taken = false;
    });
  }

  private once(free: () => void): () => void {
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      free();
      const waiting = [...this.waiting];
      this.waiting.clear();
      for (const wake of waiting) wake();
    };
  }

  private changed(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        signal.removeEventListener("abort", wake);
        this.waiting.delete(wake);
        resolve();
      };
      this.waiting.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }
}
