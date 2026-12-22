/**
 * Daemon end of the Claude Code bridge (spec claude-code-voice-bridge, phase 1).
 *
 * Holds at most one connected engine-voice channel (a newer one replaces the older). In Claude
 * Code mode the voice session forwards finished spoken turns here (`forward`); Claude's `speak`
 * calls come back as frames and are handed to the speech sink (the VoiceHub), whose answer goes
 * back to the channel as `speak_result`.
 *
 * Privacy: no utterance or spoken text is logged.
 */
import { MAX_BRIDGE_TEXT, parseBridgeClientMessage, type BridgeServerMessage } from "./wire.js";

export interface BridgeSocket {
  readonly data: object;
  send(data: string): number;
  close(code?: number, reason?: string): void;
}

import type { AnnounceResult } from "../voice/index.js";
export type { AnnounceResult };

export type SpeechSink = (text: string) => AnnounceResult;

export const BRIDGE_REPLACED_CODE = 4000;

export interface BridgeFallback {
  readonly available: boolean;
  readonly unavailableReason: string | undefined;
  forward(text: string): boolean;
  stop(): void;
}

export class ClaudeCodeBridge {
  private socket: BridgeSocket | undefined;
  private fallback: BridgeFallback | undefined;
  private answerTaker: ((text: string, startedAt: number) => boolean) | undefined;
  private waitingFn: (() => boolean) | undefined;
  private readonly listeners = new Set<(connected: boolean) => void>();
  private nextUtterance = 1;
  private sink: SpeechSink = () => ({ spoken: false, reason: "voice is not ready" });

  setSink(sink: SpeechSink): void {
    this.sink = sink;
  }

  setAnswerTaker(take: (text: string, startedAt: number) => boolean, waiting?: () => boolean): void {
    this.answerTaker = take;
    this.waitingFn = waiting;
  }

  questionWaiting(): boolean {
    return this.waitingFn?.() ?? false;
  }

  consumeAnswer(text: string, startedAt: number): boolean {
    return this.answerTaker?.(text, startedAt) ?? false;
  }

  setFallback(fallback: BridgeFallback): void {
    this.fallback = fallback;
  }

  get connected(): boolean {
    return this.socket !== undefined || (this.fallback?.available ?? false);
  }

  get unavailableReason(): string | undefined {
    if (this.connected) return undefined;
    return this.fallback?.unavailableReason ?? "No Claude Code session is connected. Start one with the engine-voice channel.";
  }

  onChange(fn: (connected: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  open(ws: BridgeSocket): void {
    const prev = this.socket;
    this.socket = ws;
    if (prev && prev !== ws) prev.close(BRIDGE_REPLACED_CODE, "replaced by a newer channel");
    else this.emit(true);
  }

  close(ws: BridgeSocket): void {
    if (this.socket !== ws) return;
    this.socket = undefined;
    this.emit(this.connected);
  }

  message(ws: BridgeSocket, raw: string | Uint8Array): void {
    if (this.socket !== ws || typeof raw !== "string") return;
    const msg = parseBridgeClientMessage(raw);
    if (!msg) return;
    let result: AnnounceResult;
    try {
      result = this.sink(msg.text);
    } catch (err) {
      console.error("[bridge] speak failed:", (err as Error).message);
      result = { spoken: false, reason: "speech failed" };
    }
    this.send(ws, result.spoken ? { type: "speak_result", id: msg.id, spoken: true } : { type: "speak_result", id: msg.id, spoken: false, reason: result.reason });
  }

  forward(text: string): boolean {
    const ws = this.socket;
    if (!ws) return this.fallback?.forward(text) ?? false;
    return this.send(ws, { type: "utterance", utterance_id: String(this.nextUtterance++), text: text.slice(0, MAX_BRIDGE_TEXT) });
  }

  stop(): void {
    const ws = this.socket;
    this.socket = undefined;
    ws?.close(1001, "daemon stopping");
    this.fallback?.stop();
    this.listeners.clear();
  }

  private send(ws: BridgeSocket, msg: BridgeServerMessage): boolean {
    try {
      return ws.send(JSON.stringify(msg)) !== 0;
    } catch {
      return false;
    }
  }

  private emit(connected: boolean): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(connected);
      } catch (err) {
        console.error("[bridge] listener failed:", (err as Error).message);
      }
    }
  }
}
