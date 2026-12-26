import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MANIFEST_FILE, ManifestSchema } from "@agentic/contracts";
import { CHAT_CONNECTIONS } from "./adapters/chat/index.js";
import { estimateUsd, priceOf } from "./cost.js";

const CHAT = join(import.meta.dir, "adapters/chat");

test("every chat connection is a folder whose manifest names it, and every folder is in the list", () => {
  const folders = readdirSync(CHAT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const manifests = folders.map((folder) => ManifestSchema.parse(JSON.parse(readFileSync(join(CHAT, folder, MANIFEST_FILE), "utf8"))));
  expect(manifests.map((m) => [m.id, m.kind])).toEqual(folders.map((folder) => [folder, "model-connection"]));
  expect(CHAT_CONNECTIONS.map((c) => c.id).sort()).toEqual(folders);
});

test("a model named like an object's own property has no price", () => {
  const used = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  expect(estimateUsd({ provider: "openai", model: "gpt-6-luna" }, used)).toBe(0.1);
  for (const model of ["constructor", "toString"]) {
    expect(priceOf("openai", model)).toBeUndefined();
    expect(priceOf("google", model)).toBeUndefined();
    expect(estimateUsd({ provider: "openai", model }, used)).toBeNull();
  }
});
