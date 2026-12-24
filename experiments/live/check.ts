import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIC_SAMPLE_RATE } from "@agentic/voice-wire";
import { bytesToPcm } from "../../apps/daemon/domains/voice/worker-host.js";
import type { Ears } from "./brain.js";
import { Duet } from "./duet.js";
import { startModels } from "./models.js";
import type { ServerMessage } from "./wire.js";

const FRAME = 640;
const PHRASES = [
  ["Samantha", "Good morning. What can you help me with?"],
  ["Lesya", "Привіт! Розкажи мені коротко про Краків."],
  ["Zosia", "Dzień dobry. Jaka jest stolica Polski?"],
  ["Milena", "Привет! Посоветуй, что приготовить на ужин."],
] as const;

const folder = mkdtempSync(join(tmpdir(), "engine-live-"));
const sounds = PHRASES.map(([voice, text], i) => {
  const file = join(folder, `${i}.wav`);
  Bun.spawnSync(["say", "-v", voice, "-o", file, `--data-format=LEI16@${MIC_SAMPLE_RATE}`, text]);
  const bytes = new Uint8Array(readFileSync(file));
  const at = Buffer.from(bytes).indexOf("data") + 8;
  return bytesToPcm(bytes.subarray(at));
});
rmSync(folder, { recursive: true, force: true });

const models = await startModels(47794, undefined);
await models.ready;

for (const ears of ["sound", "text", "both"] satisfies Ears[]) {
  const got: ServerMessage[] = [];
  let samples = 0;
  const duet = new Duet({ ...models, ears, send: (m) => got.push(m), sendAudio: (pcm) => (samples += pcm.length) });
  await duet.load();
  console.log(`\n== ears: ${ears}`);
  for (const [i, sound] of sounds.entries()) {
    got.length = 0;
    samples = 0;
    const quiet = new Int16Array(MIC_SAMPLE_RATE * 25);
    const all = new Int16Array(sound.length + quiet.length);
    all.set(sound);
    for (let at = 0; at < all.length; at += FRAME) {
      duet.feed(all.subarray(at, at + FRAME));
      await Bun.sleep((FRAME / MIC_SAMPLE_RATE) * 1000);
      if (at > sound.length + MIC_SAMPLE_RATE * 4 && got.at(-1)?.type === "state" && samples > 0) break;
    }
    console.log(`said    ${PHRASES[i]?.[1]}`);
    for (const m of got) {
      if (m.type === "user") console.log(`heard   ${m.heard.engine}   (Parakeet: ${m.heard.parakeet}) [${m.lang}]`);
      if (m.type === "engine") console.log(`engine  ${m.text}`);
      if (m.type === "timing") console.log(`ms      ${JSON.stringify(m.timing)}`);
      if (m.type === "error") console.log(`error   ${m.message}`);
    }
    console.log(`voice   ${(samples / 24_000).toFixed(1)} s`);
  }
  duet.close();
}
models.stop(0);
