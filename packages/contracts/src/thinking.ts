export const THINKING_LEVELS = ["quick", "balanced", "careful"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
