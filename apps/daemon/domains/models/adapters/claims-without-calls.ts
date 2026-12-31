import type { ModelRef } from "../types.js";

const CAUGHT_CLAIMING_WORK_THAT_NEVER_RAN: readonly { model: RegExp; seen: string }[] = [
  { model: /(^|\/)grok-4\.7\b/, seen: "2026-12-31: 7 of 30 replies said that tasks were started, and none was" },
];

export const claimsWithoutCalls = (ref: ModelRef): boolean => CAUGHT_CLAIMING_WORK_THAT_NEVER_RAN.some(({ model }) => model.test(ref.model));
