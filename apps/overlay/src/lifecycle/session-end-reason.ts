import type { StatusVariant } from "../widgets/status.js";

export interface EndReasonStatus {
  variant: StatusVariant;
  message: string;
  ms: number;
}

export function statusForEndReason(reason: string): EndReasonStatus | undefined {
  switch (reason) {
    case "error":
      return {
        variant: "error" satisfies StatusVariant,
        message: "Something went wrong. Try again.",
        ms: 2000,
      };
    case "too_long":
      return {
        variant: "error" satisfies StatusVariant,
        message: "This is too long for the model. Send a shorter message, or pick another model.",
        ms: 8000,
      };
    case "timeout":
      return {
        variant: "timeout" satisfies StatusVariant,
        message: "No response — the model is taking too long. Try again.",
        ms: 2500,
      };
    default:
      return undefined;
  }
}
