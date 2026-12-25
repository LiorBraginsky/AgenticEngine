export const WORK_CALLS_MAX = 25;
export const WORK_BUDGET_MS = 180_000;

export class Work {
  private acting = 0;
  private stops = 0;
  private said = 0;

  async during<T>(act: () => Promise<T>): Promise<T> {
    this.acting++;
    try {
      return await act();
    } finally {
      this.acting--;
    }
  }

  get active(): boolean {
    return this.acting > 0;
  }

  get turn(): number {
    return this.said;
  }

  get ended(): number {
    return this.stops;
  }

  userSpoke(): void {
    this.said++;
  }

  end(): void {
    this.said++;
    this.stops++;
  }
}
