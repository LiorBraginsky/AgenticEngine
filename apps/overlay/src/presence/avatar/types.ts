import type { OrbPose } from "./pose.js";

export const ACTIVITIES = ["idle", "listening", "thinking", "working", "speaking", "attention"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const MOODS = [
  "neutral", "joyful", "playful", "calm", "focused", "concerned", "curious", "grumpy",
] as const;
export type Mood = (typeof MOODS)[number];

export type Theme = "light" | "dark";

export interface AvatarHandle {
  setState(state: Activity): void;
  setLevel(level: number): void;
  setMood(mood: Mood, intensity: number): void;
  setTheme(theme: Theme): void;
  setReducedMotion(on: boolean): void;
  wake(): void;
  pose(): OrbPose;
  paint(from?: OrbPose): void;
  destroy(): void;
}

export interface AvatarOptions {
  readonly initial?: Activity;
  readonly theme?: Theme;
  readonly reducedMotion?: boolean;
  readonly gentle?: boolean;
  readonly onFirstDraw?: () => void;
  readonly onStop?: () => void;
}

export type MountAvatar = (canvas: HTMLCanvasElement, opts?: AvatarOptions) => AvatarHandle | null;
