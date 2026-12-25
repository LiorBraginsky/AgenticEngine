import { z } from "zod";
import { SpeechError, type HeardSpeech, type SpeechCall } from "../../../speech.js";
import { bytesOf, faultOfStatus, HEAR_TIMEOUT_MS, shortCode, within } from "../http.js";

const URL = "wss://stt-rt.soniox.com/transcribe-websocket";
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_TEXT = 100_000;

const Reply = z.object({
  tokens: z.array(z.object({ text: z.string(), is_final: z.boolean().nullish(), language: z.string().max(40).nullish() })).nullish(),
  finished: z.boolean().nullish(),
  error_code: z.number().nullish(),
});

function parse(data: unknown): z.infer<typeof Reply> | undefined {
  if (typeof data !== "string" || data.length > 4 * 1024 * 1024) return undefined;
  try {
    return Reply.safeParse(JSON.parse(data)).data;
  } catch {
    return undefined;
  }
}

function mostSpoken(letters: ReadonlyMap<string, number>): string {
  return [...letters].sort(([, a], [, b]) => b - a)[0]?.[0] ?? "";
}

export async function hearLive(pcm: Int16Array, model: string, headers: Record<string, string>, call: SpeechCall): Promise<HeardSpeech> {
  const signal = within(call, HEAR_TIMEOUT_MS);
  if (signal.aborted) throw new SpeechError("offline");
  const socket = call.connect(URL, headers);
  const { promise, resolve, reject } = Promise.withResolvers<HeardSpeech>();
  const fail = (code: SpeechError["code"]): void => reject(new SpeechError(code));
  const offline = (): void => fail("offline");
  let text = "";
  const letters = new Map<string, number>();
  signal.addEventListener("abort", offline, { once: true });
  socket.addEventListener("error", offline);
  socket.addEventListener("close", offline);
  socket.addEventListener("open", () => {
    socket.send(JSON.stringify({ model, audio_format: "pcm_s16le", sample_rate: 16_000, num_channels: 1, enable_language_identification: true }));
    const bytes = bytesOf(pcm);
    for (let at = 0; at < bytes.length; at += MAX_MESSAGE_BYTES) socket.send(bytes.subarray(at, at + MAX_MESSAGE_BYTES));
    socket.send("");
  });
  socket.addEventListener("message", (ev: MessageEvent) => {
    const reply = parse(ev.data);
    if (!reply) return fail("failed");
    if (reply.error_code != null) return fail(faultOfStatus(reply.error_code));
    for (const token of reply.tokens ?? []) {
      if (!token.is_final) continue;
      text += token.text;
      if (token.language) letters.set(token.language, (letters.get(token.language) ?? 0) + token.text.trim().length);
    }
    if (text.length > MAX_TEXT) return fail("failed");
    if (reply.finished) resolve({ text: text.trim(), lang: shortCode(mostSpoken(letters)) });
  });
  try {
    return await promise;
  } finally {
    signal.removeEventListener("abort", offline);
    socket.terminate();
  }
}
