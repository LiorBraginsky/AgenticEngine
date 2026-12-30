import { APICallError } from "ai";
import type { ModelErrorKind } from "../types.js";
import { unwrapRetry } from "./ai-sdk-client.js";

const SAID: ReadonlyArray<readonly [string, RegExp]> = [
  ["incorrect_key", /(?:incorrect|invalid) (?:x-)?api[ -]key|api[ _]key[ _](?:not[ _]valid|invalid)|invalid authentication/i],
  ["credit_or_quota", /credit|quota|billing|balance|spending|spend[ _]limit/i],
  ["too_long", /context[ _]length|context window|too long|maximum prompt length|token count/i],
  ["rate_limit", /rate[ _]limit|too many requests/i],
  ["no_permission", /permission|missing scopes|forbidden/i],
];

export function logRefusal(vendor: string, err: unknown, kind: ModelErrorKind): void {
  const e = unwrapRetry(err);
  if (!APICallError.isInstance(e) || e.statusCode === undefined) return;
  const text = `${e.message} ${e.responseBody ?? ""}`;
  const said = SAID.find(([, sign]) => sign.test(text))?.[0] ?? "other";
  console.error(`[model-refusal] ${vendor} HTTP ${e.statusCode} kind=${kind} said=${said}`);
}
