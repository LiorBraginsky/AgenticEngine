export interface Since {
  readonly saidMore: boolean;
  readonly beganToSpeak: boolean;
  readonly ended: boolean;
}

export class Interruptions {
  private readonly count = { said: 0, began: 0, stops: 0 };

  now(): Since {
    const { count } = this;
    const then = { ...count };
    return {
      get saidMore() {
        return count.said !== then.said;
      },
      get beganToSpeak() {
        return count.began !== then.began;
      },
      get ended() {
        return count.stops !== then.stops;
      },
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
