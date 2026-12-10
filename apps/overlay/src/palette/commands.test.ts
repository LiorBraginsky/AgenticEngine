import { test, expect } from "bun:test";
import { matchScore, visibleCommands } from "./commands.js";

const ctx = { query: "", hasConversation: false };

test("empty query: Ask first, then every command; Continue only with a conversation", () => {
  expect(visibleCommands(ctx).map((c) => c.id)).toEqual(["ask", "new", "claude", "settings", "memory", "hide"]);
  // Live test 2026-12-10: the look changes only in Settings, never from the palette.
  expect(visibleCommands({ ...ctx, query: "look" }).map((c) => c.id)).not.toContain("look");
  expect(visibleCommands({ ...ctx, hasConversation: true }).map((c) => c.id)[1]).toBe("continue");
});

test("typing keeps Ask on top with the text, and filters commands", () => {
  const list = visibleCommands({ ...ctx, query: "sett" });
  expect(list[0]).toMatchObject({ id: "ask", title: "sett" });
  expect(list[1]!.id).toBe("settings");
  expect(list.map((c) => c.id)).not.toContain("memory");
});

test("keywords match too (connectors → Settings, forget → Memory)", () => {
  expect(visibleCommands({ ...ctx, query: "connectors" })[1]!.id).toBe("settings");
  expect(visibleCommands({ ...ctx, query: "forget" })[1]!.id).toBe("memory");
});

test("a question that matches nothing leaves only Ask", () => {
  expect(visibleCommands({ ...ctx, query: "what's the weather in Kyiv?" }).map((c) => c.id)).toEqual(["ask"]);
});

test("matchScore: subsequence, prefers word starts and runs", () => {
  expect(matchScore("New conversation", "nc")).toBeGreaterThan(0);
  expect(matchScore("New conversation", "xz")).toBe(-1);
  expect(matchScore("Settings", "set")).toBeGreaterThan(matchScore("Settings", "stn"));
});

test("Claude Code command flips with the voice target and matches 'claude'", () => {
  const off = visibleCommands({ ...ctx, query: "claude" });
  expect(off[1]).toMatchObject({ id: "claude", title: "Talk to Claude Code" });
  const on = visibleCommands({ ...ctx, talkingToClaudeCode: true });
  expect(on.find((c) => c.id === "claude")?.title).toBe("Talk to Engine again");
});
