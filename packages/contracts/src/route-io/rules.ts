import { z } from "zod";

export const RULE_MAX_CHARS = 200;
export const RULES_MAX_CHARS = 10_000;

export const RuleNote = z.object({
  id: z.uuid(),
  kind: z.enum(["saved", "ask", "failed"]),
  text: z.string().min(1).max(RULE_MAX_CHARS),
});

export type RuleNote = z.infer<typeof RuleNote>;

export const SettingChange = z.object({
  id: z.uuid(),
  kind: z.literal("change"),
  text: z.string().min(1).max(200),
  detail: z.string().min(1).max(300).optional(),
  accept: z.string().min(1).max(40),
  refuse: z.string().min(1).max(40),
  done: z.string().min(1).max(80),
});
export type SettingChange = z.infer<typeof SettingChange>;

export const RuleNotice = z.discriminatedUnion("kind", [RuleNote, SettingChange]);
export type RuleNotice = z.infer<typeof RuleNotice>;

export const RulesReply = z.object({
  text: z.string(),
  unused: z.number().int().nonnegative(),
  notices: z.array(RuleNotice),
});
export type RulesReply = z.infer<typeof RulesReply>;

export const RuleAnswerRequest = z.object({ id: z.uuid(), answer: z.enum(["save", "remove"]) });
export type RuleAnswerRequest = z.infer<typeof RuleAnswerRequest>;

export const RuleEditRequest = z.object({ before: z.string(), text: z.string() });
export type RuleEditRequest = z.infer<typeof RuleEditRequest>;

export const RuleRefusal = z.enum(["gone", "empty", "too_long", "full", "duplicate", "changed", "failed"]);
export type RuleRefusal = z.infer<typeof RuleRefusal>;
