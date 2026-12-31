import { VOICE_LANGUAGES } from "@agentic/contracts";
import { z } from "zod";

export const WorkerEventLine = z.discriminatedUnion("ev", [
  z.object({ ev: z.literal("ready") }),
  z.object({ ev: z.literal("loading"), model: z.string() }),
  z.object({ ev: z.literal("loaded"), model: z.string() }),
  z.object({ ev: z.literal("fatal"), message: z.string() }),
  z.object({
    ev: z.literal("warning"),
    message: z.string().max(500),
    model: z.string().max(100).optional(),
    lang: z.string().max(10).optional(),
    fallback: z.string().max(100).optional(),
    why: z.string().max(100).optional(),
    during: z.enum(["loading", "speaking"]).optional(),
  }),
]);

export const WorkerReplyLine = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  ok: z.boolean().optional(),
  probs: z.array(z.number().finite()).optional(),
  prob: z.number().finite().optional(),
  voices: z.array(z.array(z.number().finite()).min(1)).optional(),
  text: z.string().optional(),
  lang: z.string().optional(),
  foreign: z.enum(VOICE_LANGUAGES).optional().catch(undefined),
  pcm: z.string().optional(),
  done: z.boolean().optional(),
  error: z.string().optional(),
  degraded: z.boolean().optional(),
});
export type WorkerReply = z.infer<typeof WorkerReplyLine>;

export function pcmToBase64(pcm: Int16Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
}

export function bytesToPcm(bytes: Uint8Array): Int16Array {
  const out = new Int16Array(bytes.byteLength >> 1);
  new Uint8Array(out.buffer).set(bytes.subarray(0, out.length * 2));
  return out;
}

export function base64ToPcm(b64: string): Int16Array {
  return bytesToPcm(Buffer.from(b64, "base64"));
}
