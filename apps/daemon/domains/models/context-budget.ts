import type { ModelRef } from "./types.js";

export const REMOTE_BUDGET_CHARS = 400_000;
export const LOCAL_BUDGET_CHARS = 24_000;

export const contextBudget = (ref: ModelRef): number => (ref.local ? LOCAL_BUDGET_CHARS : REMOTE_BUDGET_CHARS);
