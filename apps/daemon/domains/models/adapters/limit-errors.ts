import { APICallError } from "ai";
import { z } from "zod";
import type { ModelErrorKind } from "../types.js";
import { STATUS_DETAIL, unwrapRetry } from "./ai-sdk-client.js";

export interface LimitSigns {
  codes: readonly string[];
  message?: RegExp;
}

export interface LimitRules {
  tooLong: LimitSigns;
  noCredit: LimitSigns;
  temporary?: readonly string[];
}

const text = z.string().optional().catch(undefined);
const ErrorFields = z.object({
  message: text,
  code: z.union([z.string(), z.number()]).optional().catch(undefined),
  type: text,
  details: z.object({ error_code: text }).optional().catch(undefined),
  metadata: z.object({ error_type: text, limit_source: text }).optional().catch(undefined),
});
const ErrorFrame = z.union([
  z.object({ response: z.object({ error: ErrorFields }) }).transform((f) => f.response.error),
  z.object({ error: ErrorFields }).transform((f) => f.error),
  ErrorFields,
]);

function errorFrame(err: unknown): unknown {
  if (APICallError.isInstance(err)) {
    try {
      return JSON.parse(err.responseBody ?? "");
    } catch {
      return undefined;
    }
  }
  return err instanceof Error && "data" in err ? err.data : err;
}

function matches(signs: LimitSigns, codes: ReadonlySet<string>, message: string): boolean {
  return signs.codes.some((c) => codes.has(c)) || signs.message?.test(message) === true;
}

export function limitError(err: unknown, rules: LimitRules): { kind: ModelErrorKind; detail: string } | undefined {
  const e = unwrapRetry(err);
  const parsed = ErrorFrame.safeParse(errorFrame(e));
  const f = parsed.success ? parsed.data : undefined;
  const status = APICallError.isInstance(e) ? e.statusCode : f?.code;
  const codes = new Set(
    [f?.code, f?.type, f?.details?.error_code, f?.metadata?.error_type, f?.metadata?.limit_source].filter((c): c is string => typeof c === "string"),
  );
  const message = f?.message ?? "";
  if (rules.temporary?.some((c) => codes.has(c))) return undefined;
  if (status === 402 || matches(rules.noCredit, codes, message)) return { kind: "no_credit", detail: STATUS_DETAIL.no_credit };
  if (status === 413 || matches(rules.tooLong, codes, message)) return { kind: "too_long", detail: STATUS_DETAIL.too_long };
  return undefined;
}
