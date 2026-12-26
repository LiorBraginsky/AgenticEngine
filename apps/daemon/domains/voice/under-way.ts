export class UnderWay {
  private chain: Promise<void> = Promise.resolve();
  private readonly inflight = new Set<Promise<unknown>>();

  next(step: () => Promise<void>): void {
    this.chain = this.chain.then(step);
  }

  track(p: Promise<unknown>): void {
    const t = p.finally(() => this.inflight.delete(t));
    this.inflight.add(t);
  }

  async settled(): Promise<void> {
    for (;;) {
      const chain = this.chain;
      await chain;
      await Promise.allSettled([...this.inflight]);
      if (chain === this.chain && this.inflight.size === 0) return;
    }
  }

  async inOrder(): Promise<void> {
    for (let chain = this.chain; ; chain = this.chain) {
      await chain;
      if (chain === this.chain) return;
    }
  }
}
