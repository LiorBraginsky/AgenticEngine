import type { KeyProblem } from "@agentic/contracts";
import { APICallError } from "ai";
import type { ModelErrorKind } from "../types.js";
import { logRefusal } from "./refusal-log.js";

// A working key may be barred from the list alone: https://community.openai.com/t/1378804
const LIST_ONLY = /missing scopes/i;

export function listRefusal(vendor: string, classify: (err: unknown) => { kind: ModelErrorKind }): (status: number, body: string) => KeyProblem | undefined {
  return (status, body) => {
    const err = new APICallError({ message: body, url: "", requestBodyValues: {}, statusCode: status, responseBody: body });
    const { kind } = classify(err);
    logRefusal(vendor, err, kind);
    if (kind === "no_credit") return "no_credit";
    return kind === "auth" && status !== 403 && !LIST_ONLY.test(body) ? "key_refused" : undefined;
  };
}
