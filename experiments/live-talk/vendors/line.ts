import { SpeechError, type SpeechFault } from "../../../apps/daemon/domains/models/index.js";
import type { LiveCall, LocalSocket } from "../live.js";
import { frameOf, hangUp, sendJson, type z } from "./wire.js";

const faultOfStatus = (status: number): SpeechFault => (status === 401 || status === 403 ? "refused" : status === 402 || status === 429 ? "limit" : "failed");
const faultOfHandshake = (message: string): SpeechFault => {
  const status = /status code: (\d+)/.exec(message)?.[1];
  return status ? faultOfStatus(Number(status)) : "offline";
};

export interface Line {
  send(frame: unknown): void;
  close(goodbye?: unknown): void;
}

export interface LineOptions<F> {
  host: string;
  path: string;
  headers: Record<string, string>;
  frame: z.ZodType<F>;
  setup: readonly unknown[];
  ready(frame: F): boolean;
  on(frame: F): void;
  closed(why: SpeechFault): void;
}

export function openLine<F>(call: LiveCall, o: LineOptions<F>): Promise<Line> {
  const { promise, resolve, reject } = Promise.withResolvers<Line>();
  const socket: LocalSocket = call.connect(`${call.base ?? o.host}${o.path}`, o.headers);
  let up = false;
  let over = false;
  let fault: SpeechFault = "offline";
  const line: Line = {
    send: (frame) => sendJson(socket, frame),
    close: (goodbye) => {
      over = true;
      if (goodbye !== undefined) sendJson(socket, goodbye);
      hangUp(socket);
    },
  };
  socket.addEventListener("open", () => o.setup.forEach((frame) => line.send(frame)));
  socket.addEventListener("error", (ev) => (fault = faultOfHandshake((ev as ErrorEvent).message ?? "")));
  socket.addEventListener("close", () => {
    if (!up) reject(new SpeechError(fault));
    else if (!over) o.closed("offline");
    over = true;
  });
  socket.addEventListener("message", (ev: MessageEvent) => {
    const frame = frameOf(o.frame, ev.data);
    if (over || frame === undefined) return;
    if (!up && o.ready(frame)) {
      up = true;
      resolve(line);
    }
    o.on(frame);
  });
  return promise;
}
