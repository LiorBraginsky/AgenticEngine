import { RuleRefusal, RulesReply, type RuleAnswerRequest, type RuleEditRequest } from "@agentic/contracts";
import { clientOf, reached, refusalBody, type SettingsApiDeps } from "../settings/api.js";

export type RulesResult = { kind: "ok"; view: RulesReply } | { kind: "refused"; reason: RuleRefusal };

async function toRules(res: Response | null): Promise<RulesResult> {
  if (res?.status === 409) {
    const reason = RuleRefusal.safeParse((await refusalBody(res))["error"]);
    return { kind: "refused", reason: reason.success ? reason.data : "failed" };
  }
  if (res?.status === 413) return { kind: "refused", reason: "too_long" };
  if (res?.ok !== true) return { kind: "refused", reason: "failed" };
  try {
    const view = RulesReply.safeParse(await res.json());
    return view.success ? { kind: "ok", view: view.data } : { kind: "refused", reason: "failed" };
  } catch {
    return { kind: "refused", reason: "failed" };
  }
}

export async function loadRules(deps: SettingsApiDeps): Promise<RulesResult> {
  return toRules(reached(await clientOf(deps).send("settings.rules")));
}

export async function answerRule(deps: SettingsApiDeps, body: RuleAnswerRequest): Promise<RulesResult> {
  return toRules(reached(await clientOf(deps).send("settings.rules-answer", { body })));
}

export async function editRules(deps: SettingsApiDeps, body: RuleEditRequest): Promise<RulesResult> {
  return toRules(reached(await clientOf(deps).send("settings.rules-edit", { body })));
}

export const REFUSAL_TEXT: Record<RuleRefusal, string> = {
  gone: "This rule is no longer there.",
  empty: "A rule needs some words.",
  too_long: "A rule can have up to 200 characters.",
  full: "There is no room for another rule. Make the text under Rules in Memory shorter.",
  duplicate: "This rule is already saved.",
  changed: "Rules changed meanwhile.",
  failed: "That didn't work. Try again.",
};
