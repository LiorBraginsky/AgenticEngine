export const ACTIVITIES = ["idle", "listening", "thinking", "working", "speaking", "attention"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const MOODS = [
  "neutral", "joyful", "playful", "calm", "focused", "concerned", "curious", "grumpy",
] as const;
export type Mood = (typeof MOODS)[number];

export type Theme = "light" | "dark";

export const PLACES = ["free", "left", "right"] as const;
export type Place = (typeof PLACES)[number];

export const IDLE_ACTS = ["doze"] as const;
export type IdleAct = (typeof IDLE_ACTS)[number];

export interface ChibiPose {
  readonly at: number;
  readonly values: readonly number[];
}

export interface Tuning {
  size: number;
  speed: number;
}

export interface ChibiHandle {
  setState(state: Activity): void;
  setLevel(level: number): void;
  setMood(mood: Mood, intensity: number): void;
  setTheme(theme: Theme): void;
  setReducedMotion(on: boolean): void;
  wake(): void;
  pose(): ChibiPose;
  paint(from?: ChibiPose): void;
  destroy(): void;

  setMuted(on: boolean): void;
  setPlace(place: Place): void;
  sleep(side: "left" | "right" | null): void;
  peek(on: boolean): void;
  setVelocity(x: number, y: number): void;
  setGaze(x: number, y: number): void;
  play(act: IdleAct): void;
  tune(values: Partial<Tuning>): void;
}

export interface ChibiOptions {
  readonly initial?: Activity;
  readonly theme?: Theme;
  readonly reducedMotion?: boolean;
  readonly gentle?: boolean;
  readonly muted?: boolean;
  readonly place?: Place;
  readonly tuning?: Partial<Tuning>;
  readonly onFirstDraw?: () => void;
  readonly onStop?: () => void;
}

export type MountChibi = (canvas: HTMLCanvasElement, opts?: ChibiOptions) => ChibiHandle | null;
