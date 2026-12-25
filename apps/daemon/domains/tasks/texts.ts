import { z } from "zod";

const StepText = z.object({ text: z.string(), urls: z.array(z.string()).optional() });
export type StepText = z.infer<typeof StepText>;

export const DONE_BEFORE_CRASH = "Done.";

export const writeStepText = (value: StepText): string => JSON.stringify(value);

export function readStepText(raw: string | null): StepText | undefined {
  if (raw === null) return undefined;
  try {
    return StepText.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}
