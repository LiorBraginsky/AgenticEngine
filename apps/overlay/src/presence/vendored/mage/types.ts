export const ACTIVITIES = ["idle", "listening", "thinking", "working", "speaking", "attention"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const MOODS = [
  "neutral", "joyful", "playful", "calm", "focused", "concerned", "curious", "grumpy",
] as const;
export type Mood = (typeof MOODS)[number];

export type Theme = "light" | "dark";

export const FIGURE_NAMES = ["moon", "potion", "crystal", "key", "ghost", "planet"] as const;
export type FigureName = (typeof FIGURE_NAMES)[number];

export const IDLE_ACTS = ["stars", "doze"] as const;
export type IdleAct = (typeof IDLE_ACTS)[number];

export const PLACES = ["free", "left", "right"] as const;
export type Place = (typeof PLACES)[number];

export interface MagePose {
  readonly at: number;
  readonly values: readonly number[];
}

export interface Tuning {
  size: number;
  speed: number;
}

export interface MageHandle {
  setState(state: Activity): void;
  setLevel(level: number): void;
  setMood(mood: Mood, intensity: number): void;
  setTheme(theme: Theme): void;
  setReducedMotion(on: boolean): void;
  wake(): void;
  pose(): MagePose;
  paint(from?: MagePose): void;
  destroy(): void;

  setMuted(on: boolean): void;
  setPlace(place: Place): void;
  peek(on: boolean): void;
  setVelocity(x: number, y: number): void;
  setGaze(x: number, y: number): void;
  setFigures(names: readonly FigureName[] | null): void;
  nextFigure(): void;
  play(act: IdleAct): void;
  tune(values: Partial<Tuning>): void;
}

export interface MageOptions {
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

export type MountMage = (canvas: HTMLCanvasElement, opts?: MageOptions) => MageHandle | null;
