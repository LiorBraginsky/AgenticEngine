import { test, expect } from "bun:test";
import { matchScore, visibleCommands } from "./commands.js";

const ctx = { query: "" };

test("empty query: the conversation row first, then every command; nothing starts a new conversation", () => {
  expect(visibleCommands(ctx).map((c) => c.id)).toEqual(["ask", "rituals", "settings", "memory", "hide"]);
  expect(visibleCommands(ctx)[0]!.title).toBe("To conversation");
  expect(visibleCommands({ ...ctx, query: "new conversation" }).map((c) => c.title)).not.toContain("New conversation");
  // Live test 2026-12-10: the look changes only in Settings, never from the palette.
  expect(visibleCommands({ ...ctx, query: "look" }).map((c) => c.id)).not.toContain("look");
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
  expect(matchScore("Rituals & commitments", "rc")).toBeGreaterThan(0);
  expect(matchScore("Rituals & commitments", "xz")).toBe(-1);
  expect(matchScore("Settings", "set")).toBeGreaterThan(matchScore("Settings", "stn"));
});

test("no command switches the voice to Claude Code; a switched voice can go back to Engine", () => {
  expect(visibleCommands({ ...ctx, query: "" }).some((c) => c.id === "claude")).toBe(false);
  expect(visibleCommands({ ...ctx, query: "claude" }).some((c) => c.id === "claude")).toBe(false);
  const on = visibleCommands({ ...ctx, talkingToClaudeCode: true });
  expect(on.find((c) => c.id === "claude")?.title).toBe("Talk to Engine again");
});
