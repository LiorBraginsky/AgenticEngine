export interface Since {
  saidMore(): boolean;
  beganToSpeak(): boolean;
  ended(): boolean;
}

export class Interruptions {
  private readonly count = { said: 0, began: 0, stops: 0 };

  mark(): Since {
    const { count } = this;
    const then = { ...count };
    return {
      saidMore: () => count.said !== then.said,
      beganToSpeak: () => count.began !== then.began,
      ended: () => count.stops !== then.stops,
    };
  }

  speechBegan(): void {
    this.count.began++;
  }

  userSpoke(): void {
    this.count.said++;
  }

  stop(): void {
    this.count.said++;
    this.count.stops++;
  }
}
