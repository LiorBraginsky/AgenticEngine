/** Test helper: a scriptable fake of the /voice socket (mirrors ws/connection-manager.test.ts). */
import { parseClientMessage } from "@agentic/voice-wire";
import type { VoiceSocketLike } from "./voice-client.js";

export function makeFakeSocket() {
  const listeners: Record<string, ((ev: { data?: unknown; code?: number }) => void)[]> = {};
  const sent: (string | ArrayBuffer)[] = [];
  let closed = false;
  const ws: VoiceSocketLike = {
    binaryType: "blob",
    send: (d) => { sent.push(d); },
    close: () => { closed = true; (listeners["close"] ?? []).forEach((cb) => cb({})); },
    addEventListener: (t, cb) => { (listeners[t] ??= []).push(cb); },
  };
  const fire = (t: string, ev: { data?: unknown; code?: number } = {}) => (listeners[t] ?? []).forEach((cb) => cb(ev));
  const json = () => sent.filter((d): d is string => typeof d === "string").map((d) => parseClientMessage(d));
  const binary = () => sent.filter((d): d is ArrayBuffer => d instanceof ArrayBuffer);
  return { ws, sent, fire, json, binary, get closed() { return closed; } };
}
