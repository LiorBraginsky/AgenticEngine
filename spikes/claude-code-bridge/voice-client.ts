#!/usr/bin/env bun
/**
 * SPIKE: the Engine end of the bridge, as a terminal stand-in for the voice pipeline.
 *
 * Each line you type is what Lior "said" (the STT transcript). What Claude says comes back on the
 * SSE stream and is printed; on macOS it is also spoken with `say` (argument array, no shell).
 * A tool-approval prompt is spoken/printed and the next line you type answers it: "так"/"yes"/"y"
 * allows, anything else denies.
 *
 * Usage: bun spikes/claude-code-bridge/voice-client.ts   (after Claude Code started the channel)
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import { tokenPath } from "./channel.js";

const Conn = z.object({ port: z.number().int().positive(), token: z.string().min(32) });
const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello") }),
  z.object({ type: z.literal("speak"), text: z.string() }),
  z.object({
    type: z.literal("permission_request"),
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
  }),
]);

const conn = Conn.parse(JSON.parse(readFileSync(tokenPath(), "utf8")));
const base = `http://127.0.0.1:${conn.port}`;
const auth = { authorization: `Bearer ${conn.token}` };

let pendingApproval: string | undefined;
let speaking: Promise<void> = Promise.resolve();

function say(text: string): void {
  process.stdout.write(`\n🔊 ${text}\n> `);
  if (process.platform !== "darwin" || process.env.ENGINE_VOICE_MUTE === "1") return;
  speaking = speaking.then(async () => {
    await Bun.spawn(["say", text], { stdout: "ignore", stderr: "ignore" }).exited;
  });
}

async function listen(): Promise<void> {
  // Bun's fetch times out an idle response by default; an SSE stream is idle between turns.
  const res = await fetch(`${base}/events`, { headers: auth, timeout: false } as RequestInit);
  if (!res.ok || !res.body) throw new Error(`events: HTTP ${res.status}`);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      if (!frame.startsWith("data: ")) continue;
      const e = Event.safeParse(JSON.parse(frame.slice(6)));
      if (!e.success) continue;
      if (e.data.type === "hello") process.stdout.write("connected to Claude Code. Type what you would say.\n> ");
      if (e.data.type === "speak") say(e.data.text);
      if (e.data.type === "permission_request") {
        pendingApproval = e.data.request_id;
        say(`Claude wants to use ${e.data.tool_name}: ${e.data.description}. Allow? Say yes or no.`);
      }
    }
  }
}

async function post(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) process.stdout.write(`(${path}: HTTP ${res.status})\n> `);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  if (pendingApproval) {
    const id = pendingApproval;
    pendingApproval = undefined;
    const allow = /^(так|yes|y|да|ок|ok)\b/i.test(text);
    void post("/verdict", { request_id: id, behavior: allow ? "allow" : "deny" });
    return;
  }
  void post("/utterance", { text });
});

// Reconnect after a drop (Mac sleep, channel restart) instead of crashing.
for (;;) {
  try {
    await listen();
  } catch (e) {
    process.stdout.write(`\n(connection lost: ${(e as Error).name}; reconnecting)\n`);
  }
  await Bun.sleep(2000);
}
