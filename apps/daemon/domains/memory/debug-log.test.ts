import { test, expect, spyOn, beforeEach, afterEach } from "bun:test";
import { installLogGuard } from "../../src/log-guard.js";

let savedDebug: string | undefined;
beforeEach(() => { savedDebug = process.env["MEMORY_DEBUG"]; });
afterEach(() => {
  if (savedDebug === undefined) delete process.env["MEMORY_DEBUG"];
  else process.env["MEMORY_DEBUG"] = savedDebug;
});

test("MEMORY_DEBUG unset → memDebug does NOT call console.error", async () => {
  delete process.env["MEMORY_DEBUG"];

  const { memDebug } = await import("./debug-log.js");
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("distill", { threadId: "t1", sinceTurn: -1, tail: [], candidates: [] });
    memDebug("retrieve", { forThreadId: "t1", injected: [] });
    memDebug("forget", { route: "forgetFact", target: {}, deletedIds: [], deletedCount: 0 });
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("MEMORY_DEBUG=0 → memDebug does NOT call console.error", async () => {
  process.env["MEMORY_DEBUG"] = "0";

  const { memDebug } = await import("./debug-log.js");
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("distill", { threadId: "t1", sinceTurn: -1, tail: [], candidates: [] });
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("MEMORY_DEBUG=1 + distill stage → exactly one [memory-debug] distill line with expected JSON keys", async () => {
  process.env["MEMORY_DEBUG"] = "1";

  const { memDebug, MEMORY_DEBUG } = await import("./debug-log.js");
  expect(MEMORY_DEBUG()).toBe(true);

  const captured: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    captured.push(args.join(" "));
  });
  try {
    memDebug("distill", {
      threadId: "t1",
      sinceTurn: 0,
      tail: [{ id: "m1", role: "user", len: 10, preview: "hello ther" }],
      candidates: [{ ordinal: 1, id: "f1", factPreview: "user likes" }],
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const line = captured[0]!;
    expect(line).toContain("[memory-debug]");
    expect(line).toContain("distill");
    const jsonPart = line.slice(line.indexOf(" {"));
    const obj = JSON.parse(jsonPart.trim());
    expect(obj).toHaveProperty("stage", "distill");
    expect(obj).toHaveProperty("threadId", "t1");
  } finally {
    spy.mockRestore();
  }
});

test("MEMORY_DEBUG=1 + retrieve stage → one [memory-debug] retrieve line with expected shape", async () => {
  process.env["MEMORY_DEBUG"] = "1";

  const { memDebug } = await import("./debug-log.js");

  const captured: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    captured.push(args.join(" "));
  });
  try {
    memDebug("retrieve", {
      forThreadId: "t2",
      injected: [{ factPreview: "user is Lior", order: 0 }],
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const line = captured[0]!;
    expect(line).toContain("[memory-debug]");
    expect(line).toContain("retrieve");
    const jsonPart = line.slice(line.indexOf(" {"));
    const obj = JSON.parse(jsonPart.trim());
    expect(obj).toHaveProperty("stage", "retrieve");
    expect(obj).toHaveProperty("forThreadId", "t2");
  } finally {
    spy.mockRestore();
  }
});

test("MEMORY_DEBUG=1 → payload contains no key-shaped secret and no 'Bearer'", async () => {
  process.env["MEMORY_DEBUG"] = "1";
  const { memDebug } = await import("./debug-log.js");
  const key = ["sk", "ant", "api03", "q7".repeat(24)].join("-");
  const bearer = "z9".repeat(20);
  const printed: string[] = [];
  const restore = installLogGuard({ err: (line) => printed.push(line) });
  try {
    memDebug("forget", { route: "forgetFact", factPreview: `my key is ${key}`, header: `Authorization: Bearer ${bearer}`, deletedCount: 2 });
  } finally {
    restore();
  }
  expect(printed).toHaveLength(1);
  expect(printed[0]).toContain("[memory-debug] forget");
  expect(printed[0]).toContain("deletedCount");
  expect(printed[0]).not.toContain(key);
  expect(printed[0]).not.toContain(bearer);
});

test("MEMORY_DEBUG() is a function that re-reads process.env each call", async () => {
  const { MEMORY_DEBUG } = await import("./debug-log.js");

  process.env["MEMORY_DEBUG"] = "0";
  expect(MEMORY_DEBUG()).toBe(false);

  process.env["MEMORY_DEBUG"] = "1";
  expect(MEMORY_DEBUG()).toBe(true);

  delete process.env["MEMORY_DEBUG"];
  expect(MEMORY_DEBUG()).toBe(false);
});

test("MEMORY_DEBUG unset -> memDebug('action', ...) does NOT call console.error", async () => {
  delete process.env["MEMORY_DEBUG"];

  const { memDebug } = await import("./debug-log.js");
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("action", { threadId: "t", tool: "memory_forget", outcome: "applied", factPreview: "blue" });
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("MEMORY_DEBUG=1 -> memDebug('action', ...) emits exactly one [memory-debug] action line, JSON parses", async () => {
  process.env["MEMORY_DEBUG"] = "1";

  const { memDebug } = await import("./debug-log.js");
  const captured: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    captured.push(args.join(" "));
  });
  try {
    memDebug("action", { threadId: "t", tool: "memory_forget", outcome: "applied", factPreview: "blue" });

    expect(spy).toHaveBeenCalledTimes(1);
    const line = captured[0]!;
    expect(line).toContain("[memory-debug]");
    expect(line).toContain("action");
    const jsonPart = line.slice(line.indexOf(" {"));
    const obj = JSON.parse(jsonPart.trim());
    expect(obj).toHaveProperty("stage", "action");
    expect(obj).toHaveProperty("threadId", "t");
  } finally {
    spy.mockRestore();
  }
});

test("comma gate: MEMORY_DEBUG='action' enables action but NOT distill", async () => {
  process.env["MEMORY_DEBUG"] = "action";

  const { memDebug } = await import("./debug-log.js");
  const actionSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("action", { threadId: "t", tool: "memory_forget", outcome: "applied", factPreview: "x" });
    expect(actionSpy).toHaveBeenCalledTimes(1);
  } finally {
    actionSpy.mockRestore();
  }

  const distillSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("distill", { threadId: "t1", sinceTurn: -1, tail: [], candidates: [] });
    expect(distillSpy).not.toHaveBeenCalled();
  } finally {
    distillSpy.mockRestore();
  }
});

test("comma gate: MEMORY_DEBUG='distill,retrieve' enables distill but NOT action", async () => {
  process.env["MEMORY_DEBUG"] = "distill,retrieve";

  const { memDebug } = await import("./debug-log.js");
  const actionSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("action", { threadId: "t", tool: "memory_forget", outcome: "applied", factPreview: "x" });
    expect(actionSpy).not.toHaveBeenCalled();
  } finally {
    actionSpy.mockRestore();
  }

  const distillSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("distill", { threadId: "t1", sinceTurn: -1, tail: [], candidates: [] });
    expect(distillSpy).toHaveBeenCalledTimes(1);
  } finally {
    distillSpy.mockRestore();
  }
});

test("comma gate backward-compat: MEMORY_DEBUG='1' enables BOTH action and distill", async () => {
  process.env["MEMORY_DEBUG"] = "1";

  const { memDebug } = await import("./debug-log.js");
  const actionSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("action", { threadId: "t", tool: "memory_forget", outcome: "applied", factPreview: "x" });
    expect(actionSpy).toHaveBeenCalledTimes(1);
  } finally {
    actionSpy.mockRestore();
  }

  const distillSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    memDebug("distill", { threadId: "t1", sinceTurn: -1, tail: [], candidates: [] });
    expect(distillSpy).toHaveBeenCalledTimes(1);
  } finally {
    distillSpy.mockRestore();
  }
});
