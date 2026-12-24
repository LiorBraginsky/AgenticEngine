import { z } from "zod";

export const ClientMessage = z.object({ type: z.literal("ears"), ears: z.enum(["sound", "text", "both"]) });
export type ClientMessage = z.infer<typeof ClientMessage>;

export type Heard = { engine: string; parakeet: string };

export type Timing = { heardMs: number; sentenceMs: number; voiceMs: number; releasedMs: number };

export type ServerMessage =
  | { type: "loading"; what: string }
  | { type: "state"; state: "listening" | "hearing" | "thinking" | "speaking" }
  | { type: "user"; id: string; heard: Heard; lang: string }
  | { type: "retracted"; id: string }
  | { type: "engine"; id: string; text: string }
  | { type: "timing"; id: string; timing: Timing }
  | { type: "duck"; on: boolean }
  | { type: "flush" }
  | { type: "nod"; text: string }
  | { type: "error"; message: string };
