import { expect, test } from "bun:test";
import { sampleView } from "../settings/fixtures.test-util.js";
import { DEFAULT_HOTKEYS } from "../settings/types.js";
import { ownShortcuts } from "./own.js";

const answering = (body: unknown, status = 200): Parameters<typeof ownShortcuts>[0] =>
  ({ baseUrl: "http://127.0.0.1:7777", token: "TOK", fetchFn: () => Promise.resolve(new Response(JSON.stringify(body), { status })) });

test("the shortcuts in force are the person's own over the standard ones, and unknown when Engine does not answer", async () => {
  const view = sampleView();
  view.settings.hotkeys = { ...DEFAULT_HOTKEYS, voice: "CommandOrControl+O" };
  expect(await ownShortcuts(answering(view))).toEqual([DEFAULT_HOTKEYS.palette, "CommandOrControl+O"]);
  expect(await ownShortcuts(answering({}, 500))).toBeUndefined();
});
