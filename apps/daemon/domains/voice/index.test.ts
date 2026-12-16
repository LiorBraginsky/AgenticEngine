/** The voice domain's door re-exports, by name and unchanged, what code outside the domain uses. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as endConversationTool from "./end-conversation-tool.js";
import * as hub from "./hub.js";
import * as door from "./index.js";
import * as replyTap from "./reply-tap.js";
import * as text from "./text.js";
import * as voiceSession from "./voice-session.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("voice door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "ANNOUNCE_BUSY",
      "EndConversationTool",
      "MAX_SPOKEN_SENTENCES",
      "ReplyTap",
      "VoiceHub",
      "identifyLang",
      "liveVoiceHubs",
      "speakableSentences",
      "speakableText",
      "splitSentences",
      "voiceHubOptionsFromEnv",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      endConversationTool,
      hub,
      replyTap,
      text,
      voiceSession,
    ];
    expect(doorMismatches(door, sources)).toEqual([]);
  });

  test("no file inside the domain imports the door", () => {
    const files = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(ts|tsx)$/.test(name))
      .map((name) => {
        const path = join(import.meta.dir, name);
        return { path: relative(ROOT, path).split("\\").join("/"), text: readFileSync(path, "utf8") };
      });
    expect(files.map((f) => f.path)).toContain(DOOR);
    expect(doorSelfImports(files, DOOR)).toEqual([]);
  });
});
