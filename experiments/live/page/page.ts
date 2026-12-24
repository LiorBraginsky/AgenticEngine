import { SPEECH_SAMPLE_RATE } from "@agentic/voice-wire";
import { MicCapture } from "../../../apps/overlay/src/voice/mic-capture.js";
import { decodePcm16LE, encodePcm16LE, int16ToFloat } from "../../../apps/overlay/src/voice/pcm.js";
import type { ClientMessage, ServerMessage } from "../wire.js";

const find = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no #${id}`);
  return el as T;
};
const orb = find<HTMLButtonElement>("orb");
const label = orb.querySelector("span") ?? orb;
const status = find<HTMLParagraphElement>("status");
const talk = find<HTMLOListElement>("talk");

const ears = (): ClientMessage["ears"] => document.querySelector<HTMLInputElement>("#ears input:checked")?.value as ClientMessage["ears"];

const DUCKED = 0.2;
const STATES = { listening: "Listening", hearing: "Hearing you", thinking: "Thinking", speaking: "Speaking. Just talk to interrupt." };

class Voice {
  readonly ctx = new AudioContext();
  private readonly gain = this.ctx.createGain();
  private readonly playing = new Set<AudioBufferSourceNode>();
  private next = 0;

  constructor() {
    this.gain.connect(this.ctx.destination);
  }

  play(pcm: Int16Array): void {
    if (pcm.length === 0) return;
    const buffer = this.ctx.createBuffer(1, pcm.length, SPEECH_SAMPLE_RATE);
    buffer.getChannelData(0).set(int16ToFloat(pcm));
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    const at = Math.max(this.next, this.ctx.currentTime + 0.03);
    src.start(at);
    this.next = at + buffer.duration;
    this.playing.add(src);
    src.onended = () => this.playing.delete(src);
  }

  duck(on: boolean): void {
    this.gain.gain.setTargetAtTime(on ? DUCKED : 1, this.ctx.currentTime, 0.04);
  }

  flush(): void {
    for (const src of this.playing) src.stop();
    this.playing.clear();
    this.next = 0;
  }
}

function line(parent: HTMLElement, cls: string, text: string): HTMLParagraphElement {
  const p = document.createElement("p");
  p.className = cls;
  p.textContent = text;
  parent.append(p);
  return p;
}

let end: (() => void) | undefined;

function start(): void {
  const voice = new Voice();
  const mic = new MicCapture();
  const rows = new Map<string, HTMLLIElement>();
  const ws = new WebSocket(`ws://${location.host}/voice`);
  ws.binaryType = "arraybuffer";
  label.textContent = "Stop";

  const tellEars = () => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ears", ears: ears() } satisfies ClientMessage));
  };
  find("ears").onchange = tellEars;

  const stop = (why: string) => {
    if (end !== stopByUser) return;
    end = undefined;
    mic.stop();
    voice.flush();
    voice.ctx.close().catch(() => undefined);
    ws.close();
    orb.dataset["state"] = "off";
    orb.style.setProperty("--level", "0");
    label.textContent = "Start";
    status.textContent = why;
  };
  const stopByUser = () => stop("Stopped. Nothing was saved.");
  end = stopByUser;

  const listen = () => {
    mic
      .start((frame) => {
        let sum = 0;
        for (const s of frame) sum += s * s;
        orb.style.setProperty("--level", Math.min(1, Math.sqrt(sum / frame.length) / 5000).toFixed(2));
        if (ws.readyState === WebSocket.OPEN) ws.send(encodePcm16LE(frame));
      })
      .catch(() => stop("The microphone is not available. Allow it for this page and press Start."));
  };

  const show = (msg: ServerMessage) => {
    switch (msg.type) {
      case "loading":
        status.textContent = msg.what;
        return;
      case "state":
        if (orb.dataset["state"] === "off") {
          tellEars();
          listen();
        }
        orb.dataset["state"] = msg.state;
        status.textContent = STATES[msg.state];
        return;
      case "user": {
        const row = document.createElement("li");
        line(row, "you", msg.heard.engine);
        line(row, "facts", `Parakeet heard: ${msg.heard.parakeet}`);
        rows.set(msg.id, row);
        talk.prepend(row);
        return;
      }
      case "retracted":
        rows.get(msg.id)?.remove();
        return;
      case "engine": {
        const row = rows.get(msg.id);
        const said = row?.querySelector<HTMLElement>(".engine");
        if (said) said.textContent += ` ${msg.text}`;
        else if (row) line(row, "engine", msg.text);
        return;
      }
      case "timing": {
        const row = rows.get(msg.id);
        const t = msg.timing;
        const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
        if (row) line(row, "facts", `After you stopped: heard ${s(t.heardMs)}, first sentence ${s(t.sentenceMs)}, voice ready ${s(t.voiceMs)}, spoke ${s(t.releasedMs)}`);
        return;
      }
      case "duck":
        voice.duck(msg.on);
        return;
      case "flush":
        voice.flush();
        return;
      case "nod":
        status.textContent = `Heard you nod along (${msg.text}), so it keeps talking.`;
        return;
      case "error":
        status.textContent = msg.message;
        return;
    }
  };
  ws.onmessage = (ev: MessageEvent<string | ArrayBuffer>) => {
    if (typeof ev.data === "string") show(JSON.parse(ev.data) as ServerMessage);
    else voice.play(decodePcm16LE(ev.data));
  };
  ws.onclose = () => stop("The experiment closed the connection. Check the terminal.");
}

orb.addEventListener("click", () => (end ? end() : start()));
