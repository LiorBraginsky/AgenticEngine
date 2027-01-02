import { expect, test } from "bun:test";
import type { ModelState, VoiceModelsView } from "@agentic/contracts";
import { allHere } from "./voice-load.js";

const view = (states: Record<string, ModelState>): VoiceModelsView => ({ canDownload: true, inUse: [], helpers: [], models: [], states });

test("first run does not wait for a voice that can no longer be downloaded, and still waits for one that can", () => {
  const missing: ModelState = { state: "missing", bytes: 0 };
  expect(allHere(view({ pokka: { state: "installed", bytes: 1 }, "holos-uk": missing }), ["pokka", "holos-uk"])).toBe(true);
  expect(allHere(view({ pokka: missing, "holos-uk": missing }), ["pokka", "holos-uk"])).toBe(false);
});
