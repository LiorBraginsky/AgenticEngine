import type { KeyProblem } from "@agentic/contracts";
import { APICallError } from "ai";
import type { ModelErrorKind } from "../types.js";
import { logRefusal } from "./refusal-log.js";

type Refusal = (status: number, body: string) => KeyProblem | undefined;

export function listRefusal(vendor: string, classify: (err: unknown) => { kind: ModelErrorKind }, blamesKey: (status: number, body: string) => boolean = (status) => status !== 403): Refusal {
  return (status, body) => {
    const err = new APICallError({ message: body, url: "", requestBodyValues: {}, statusCode: status, responseBody: body });
    const { kind } = classify(err);
    logRefusal(vendor, err, kind);
    if (kind === "no_credit") return "no_credit";
    return kind === "auth" && blamesKey(status, body) ? "key_refused" : undefined;
  };
}
