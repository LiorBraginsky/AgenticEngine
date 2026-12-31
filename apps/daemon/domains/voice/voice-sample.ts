import { dirname, join } from "node:path";
import { VOICE_MODELS, type VoiceSampleReply } from "@agentic/contracts";
import { readUserFile, realPath } from "@agentic/kernel";
import { DEFAULT_WORKER_SCRIPT } from "./worker-host.js";

export const SAMPLES_DIR = join(dirname(DEFAULT_WORKER_SCRIPT), "samples");
const MAX_SAMPLE_BYTES = 200_000;

export async function voiceSample(modelId: string, voiceId: string | undefined, dir = SAMPLES_DIR): Promise<VoiceSampleReply> {
  const model = VOICE_MODELS.find((m) => m.id === modelId);
  const voice = model?.voices?.find((v) => v.id === (voiceId ?? model.defaultVoice));
  if (!model || !voice) return { ok: false, reason: "unavailable" };
  const file = await readUserFile(join(realPath(dir) ?? dir, model.id, `${voice.id}.mp3`), MAX_SAMPLE_BYTES);
  if ("problem" in file) return { ok: false, reason: "unavailable" };
  return { ok: true, type: "audio/mpeg", audio: Buffer.from(file.bytes).toString("base64") };
}
