import { test, expect } from "bun:test";
import type { ServerMessage } from "@agentic/voice-wire";
import { VOICE_WS_URL, VoiceClient } from "./voice-client.js";
import { makeFakeSocket } from "./fake-voice-socket.js";
import { encodePcm16LE } from "./pcm.js";

function setup() {
  const fake = makeFakeSocket();
  const calls: { url: string; protocols: string[] }[] = [];
  const messages: ServerMessage[] = [];
  const audio: Int16Array[] = [];
  let closes = 0;
  const codes: (number | undefined)[] = [];
  const client = new VoiceClient(
    (url, protocols) => { calls.push({ url, protocols }); return fake.ws; },
    "test-token",
    { onMessage: (m) => messages.push(m), onAudio: (a) => audio.push(a), onClose: (code) => { closes += 1; codes.push(code); } },
  );
  return { fake, calls, messages, audio, client, closes: () => closes, codes };
}

test("VoiceClient opens /voice on loopback with the token as the subprotocol and arraybuffer frames", () => {
  const { fake, calls, client } = setup();
  client.connect();
  expect(VOICE_WS_URL).toBe("ws://127.0.0.1:7777/voice");
  expect(calls).toEqual([{ url: VOICE_WS_URL, protocols: ["test-token"] }]);
  expect(fake.ws.binaryType).toBe("arraybuffer");
});

test("VoiceClient queues JSON until open, then sends in order; drops mic audio before open", () => {
  const { fake, client } = setup();
  client.connect();
  client.send({ type: "voice_start", reply_lang: "auto" });
  client.sendAudio(Int16Array.from([1, 2]));
  expect(fake.sent).toEqual([]);
  fake.fire("open");
  client.send({ type: "mute", muted: true });
  expect(fake.json()).toEqual([{ type: "voice_start", reply_lang: "auto" }, { type: "mute", muted: true }]);
  expect(fake.binary()).toEqual([]);
});

test("VoiceClient sends mic frames as PCM16 little-endian binary once open", () => {
  const { fake, client } = setup();
  client.connect();
  fake.fire("open");
  client.sendAudio(Int16Array.from([1, -1]));
  const [b] = fake.binary();
  expect(Array.from(new Uint8Array(b!))).toEqual([1, 0, 0xff, 0xff]);
});

test("VoiceClient parses valid text frames, ignores invalid ones, and passes binary to onAudio", () => {
  const { fake, client, messages, audio } = setup();
  client.connect();
  fake.fire("open");
  fake.fire("message", { data: JSON.stringify({ type: "user_turn", turn_id: "t1", text: "привіт", lang: "uk" }) });
  fake.fire("message", { data: "not json" });
  fake.fire("message", { data: JSON.stringify({ type: "user_turn", turn_id: "t2" }) }); // missing fields
  fake.fire("message", { data: JSON.stringify({ type: "something_else" }) });
  fake.fire("message", { data: encodePcm16LE(Int16Array.from([7, -7])) });
  fake.fire("message", { data: 42 }); // neither string nor ArrayBuffer
  expect(messages).toEqual([{ type: "user_turn", turn_id: "t1", text: "привіт", lang: "uk" }]);
  expect(audio.map((a) => Array.from(a))).toEqual([[7, -7]]);
});

test("VoiceClient.close() closes the socket, fires onClose once, and stops further traffic", () => {
  const { fake, client, closes, messages } = setup();
  client.connect();
  fake.fire("open");
  client.close();
  expect(fake.closed).toBe(true);
  expect(closes()).toBe(1);
  fake.fire("error");
  fake.fire("message", { data: JSON.stringify({ type: "barge_in" }) });
  client.send({ type: "voice_stop" });
  expect(closes()).toBe(1);
  expect(messages).toEqual([]);
  expect(fake.json()).toEqual([]);
});

test("VoiceClient reports a server-side close through onClose", () => {
  const { fake, client, closes } = setup();
  client.connect();
  fake.fire("open");
  fake.fire("close");
  expect(closes()).toBe(1);
  expect(client.isOpen).toBe(false);
});

test("VoiceClient passes the server's close code on; an error and its own close() carry none", () => {
  const a = setup();
  a.client.connect();
  a.fake.fire("open");
  a.fake.fire("close", { code: 1000 });
  expect(a.codes).toEqual([1000]);
  const b = setup();
  b.client.connect();
  b.fake.fire("error");
  b.fake.fire("close", { code: 1006 });
  expect(b.codes).toEqual([undefined]);
  const c = setup();
  c.client.connect();
  c.fake.fire("open");
  c.client.close();
  expect(c.codes).toEqual([undefined]);
});

test("VoiceClient.close() does not throw when the socket's own close does, and still ends the session once", () => {
  const { fake, client, closes } = setup();
  let asked = 0;
  fake.ws.close = () => { asked += 1; throw new Error("the socket is already dead"); };
  client.connect();
  fake.fire("open");
  expect(() => client.close()).not.toThrow();
  expect(asked).toBe(1);
  expect(closes()).toBe(1);
  expect(client.isOpen).toBe(false);
});
