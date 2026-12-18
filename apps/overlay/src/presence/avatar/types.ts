/** The public contract: all a host app needs to read. */

export const ACTIVITIES = ["idle", "listening", "thinking", "working", "speaking", "attention"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const MOODS = [
  "neutral", "joyful", "playful", "calm", "focused", "concerned", "curious", "grumpy",
] as const;
export type Mood = (typeof MOODS)[number];

export type Theme = "light" | "dark";

export interface AvatarHandle {
  /** What the assistant is doing: rhythm, colour, energy. */
  setState(state: Activity): void;
  /** Live voice loudness 0..1, already smoothed by the caller. */
  setLevel(level: number): void;
  /** How it feels: a layer blended over any activity. `intensity` 0..1. */
  setMood(mood: Mood, intensity: number): void;
  setTheme(theme: Theme): void;
  setReducedMotion(on: boolean): void;
  /** The canvas may be visible again: draw at once instead of at the next poll. */
  wake(): void;
  destroy(): void;
}

export interface AvatarOptions {
  readonly initial?: Activity;
  readonly theme?: Theme;
  readonly reducedMotion?: boolean;
  /** After the first frame is on the canvas: hide your fallback only now. */
  readonly onFirstDraw?: () => void;
  /** The avatar gave up by itself (GL context lost, canvas detached): show your fallback again. */
  readonly onStop?: () => void;
}

/** Returns null when WebGL is unavailable: keep your fallback. */
export type MountAvatar = (canvas: HTMLCanvasElement, opts?: AvatarOptions) => AvatarHandle | null;
