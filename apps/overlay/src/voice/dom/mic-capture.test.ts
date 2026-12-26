import { afterEach, expect, test } from "bun:test";
import { MicCapture } from "../mic-capture.js";

const real = {
  mediaDevices: Object.getOwnPropertyDescriptor(navigator, "mediaDevices"),
  AudioContext: Object.getOwnPropertyDescriptor(globalThis, "AudioContext"),
  AudioWorkletNode: Object.getOwnPropertyDescriptor(globalThis, "AudioWorkletNode"),
};

function put(target: object, key: string, was: PropertyDescriptor | undefined): void {
  if (was === undefined) Reflect.deleteProperty(target, key);
  else Object.defineProperty(target, key, was);
}

afterEach(() => {
  put(navigator, "mediaDevices", real.mediaDevices);
  put(globalThis, "AudioContext", real.AudioContext);
  put(globalThis, "AudioWorkletNode", real.AudioWorkletNode);
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function fakeMac() {
  let mic = "headphones";
  const track = Object.assign(new EventTarget(), { readyState: "live", stop: () => {} });
  const devices = Object.assign(new EventTarget(), {
    enumerateDevices: () => Promise.resolve([{ kind: "audioinput", deviceId: mic }]),
    getUserMedia: () => Promise.resolve({ getTracks: () => [track], getAudioTracks: () => [track] }),
  });
  class Node {
    readonly port = { onmessage: null };
    connect(): void {}
    disconnect(): void {}
  }
  class Context {
    state = "running";
    readonly sampleRate = 48_000;
    readonly destination = {};
    readonly audioWorklet = { addModule: () => Promise.resolve() };
    createMediaStreamSource(): Node {
      return new Node();
    }
    close(): Promise<void> {
      this.state = "closed";
      return Promise.resolve();
    }
  }
  Object.defineProperty(navigator, "mediaDevices", { value: devices, configurable: true });
  Object.defineProperty(globalThis, "AudioContext", { value: Context, configurable: true });
  Object.defineProperty(globalThis, "AudioWorkletNode", { value: Node, configurable: true });
  const change = async (id: string): Promise<void> => {
    mic = id;
    devices.dispatchEvent(new Event("devicechange"));
    await settle();
  };
  return { track, change };
}

async function open() {
  const mac = fakeMac();
  let told = 0;
  const cap = new MicCapture();
  await cap.start(() => {}, () => { told += 1; });
  await settle();
  return { ...mac, cap, told: () => told };
}

test("an open microphone tells when another one becomes the default", async () => {
  const t = await open();
  await t.change("built-in");
  expect(t.told()).toBe(1);
  t.cap.stop();
});

test("an open microphone tells when it goes away", async () => {
  const t = await open();
  t.track.dispatchEvent(new Event("ended"));
  expect(t.told()).toBe(1);
  t.cap.stop();
});

test("a stopped microphone tells nothing", async () => {
  const t = await open();
  t.cap.stop();
  t.track.dispatchEvent(new Event("ended"));
  await t.change("built-in");
  expect(t.told()).toBe(0);
});
