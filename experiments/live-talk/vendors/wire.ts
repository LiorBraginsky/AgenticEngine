import { z } from "../../../apps/daemon/node_modules/zod4/index.js";
import type { LocalSocket } from "../live.js";

export { z };

const MAX_FRAME_CHARS = 4 * 1024 * 1024;

export const b64 = (pcm: Int16Array): string => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");

export function pcmOf(text: string): Int16Array {
  const bytes = Buffer.from(text, "base64");
  const out = new Int16Array(bytes.byteLength >> 1);
  new Uint8Array(out.buffer).set(bytes.subarray(0, out.length * 2));
  return out;
}

export function to24k(pcm: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor((pcm.length * 3) / 2));
  for (let i = 0; i < out.length; i++) {
    const at = (i * 2) / 3;
    const low = Math.floor(at);
    const a = pcm[low] ?? 0;
    out[i] = Math.round(a + ((pcm[low + 1] ?? a) - a) * (at - low));
  }
  return out;
}

export function frameOf<T>(schema: z.ZodType<T>, data: unknown): T | undefined {
  if (typeof data !== "string" || data.length > MAX_FRAME_CHARS) return undefined;
  try {
    return schema.safeParse(JSON.parse(data)).data;
  } catch {
    return undefined;
  }
}

export const sendJson = (socket: LocalSocket, frame: unknown): void => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
};

export function hangUp(socket: LocalSocket): void {
  if (socket.readyState !== WebSocket.CLOSED) socket.close(1000);
}
