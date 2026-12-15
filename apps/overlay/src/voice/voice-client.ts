/**
 * DOM-free client for the daemon's `/voice` WebSocket (spec voice-in-app-v1).
 *
 * - The per-install token rides Sec-WebSocket-Protocol, exactly like the main socket
 *   (ConnectionManager → factory(WS_URL, [token])). JS cannot set Origin; WKWebView does.
 * - Text frames are JSON, parsed with the frozen-for-us `parseServerMessage` (invalid → ignored).
 * - Binary frames are speech PCM16 LE @ 24 kHz → `onAudio`.
 * - JSON sent before the socket opens is queued and flushed on open (voice_start is sent right
 *   after connect). Mic audio sent before open is dropped: stale audio is worse than none.
 */
import { VOICE_WS_PATH, parseServerMessage, type ClientMessage, type ServerMessage } from "@agentic/voice-wire";
import { WS_URL } from "../ws/session-client.js";
import { decodePcm16LE, encodePcm16LE } from "./pcm.js";

export const VOICE_WS_URL = `${WS_URL}${VOICE_WS_PATH}`;

/** The subset of the browser WebSocket the voice client uses (tests inject a fake). */
export interface VoiceSocketLike {
  binaryType: string;
  send(data: string | ArrayBuffer): void;
  close(): void;
  /** `data` on "message", the close code on "close" (when the socket reports one). */
  addEventListener(type: "open" | "message" | "close" | "error", cb: (ev: { data?: unknown; code?: number }) => void): void;
}

export type VoiceSocketFactory = (url: string, protocols: string[]) => VoiceSocketLike;

export interface VoiceClientHandlers {
  onMessage(msg: ServerMessage): void;
  onAudio(pcm: Int16Array): void;
  /**
   * Fired once, when the socket closes for any reason (including our own close()). `code`: the
   * close code when the daemon's side closed it (1000: it ended the session on purpose).
   */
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
      // Anything else (e.g. a Blob if binaryType was ignored) is not ours to guess at: drop it.
    });
    s.addEventListener("close", (ev) => this.finish(ev.code));
    // An error is always followed by close in browsers; finish() is idempotent either way.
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

  /** One mic frame (PCM16 @ 16 kHz). Dropped unless the socket is open. */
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
      /* closing a dead socket must never throw out of stop() */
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
