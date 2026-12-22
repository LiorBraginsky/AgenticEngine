import { VOICE_WS_PATH, parseServerMessage, type ClientMessage, type ServerMessage } from "@agentic/voice-wire";
import { WS_URL } from "../ws/session-client.js";
import { decodePcm16LE, encodePcm16LE } from "./pcm.js";

export const VOICE_WS_URL = `${WS_URL}${VOICE_WS_PATH}`;

export interface VoiceSocketLike {
  binaryType: string;
  send(data: string | ArrayBuffer): void;
  close(): void;
  addEventListener(type: "open" | "message" | "close" | "error", cb: (ev: { data?: unknown; code?: number }) => void): void;
}

export type VoiceSocketFactory = (url: string, protocols: string[]) => VoiceSocketLike;

export interface VoiceClientHandlers {
  onMessage(msg: ServerMessage): void;
  onAudio(pcm: Int16Array): void;
  onClose(code?: number): void;
}

export class VoiceClient {
  private sock: VoiceSocketLike | undefined;
  private open = false;
  private closed = false;
  private queue: string[] = [];

  constructor(
    private readonly factory: VoiceSocketFactory,
    private readonly token: string,
    private readonly handlers: VoiceClientHandlers,
    private readonly url: string = VOICE_WS_URL,
  ) {}

  connect(): void {
    if (this.sock !== undefined || this.closed) return;
    const s = this.factory(this.url, [this.token]);
    s.binaryType = "arraybuffer";
    this.sock = s;
    s.addEventListener("open", () => {
      if (this.closed) return;
      this.open = true;
      for (const m of this.queue) s.send(m);
      this.queue = [];
    });
    s.addEventListener("message", (ev) => {
      if (this.closed) return;
      const d = ev.data;
      if (typeof d === "string") {
        const msg = parseServerMessage(d);
        if (msg !== undefined) this.handlers.onMessage(msg);
      } else if (d instanceof ArrayBuffer) {
        this.handlers.onAudio(decodePcm16LE(d));
      }
    });
    s.addEventListener("close", (ev) => this.finish(ev.code));
    s.addEventListener("error", () => this.finish());
  }

  get isOpen(): boolean {
    return this.open && !this.closed;
  }

  send(msg: ClientMessage): void {
    if (this.closed) return;
    const raw = JSON.stringify(msg);
    if (this.open && this.sock !== undefined) this.sock.send(raw);
    else this.queue.push(raw);
  }

  sendAudio(frame: Int16Array): void {
    if (!this.isOpen || this.sock === undefined) return;
    this.sock.send(encodePcm16LE(frame));
  }

  close(): void {
    const s = this.sock;
    this.finish();
    try {
      s?.close();
    } catch {
    }
  }

  private finish(code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.queue = [];
    this.handlers.onClose(code);
  }
}
