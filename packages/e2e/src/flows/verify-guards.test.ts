/**
 * The verify-engine skill's guards against network downloads (packages/e2e/src/verify): what
 * every daemon it starts gets in its environment, and how it recognises the real voice worker
 * or `uv run` in the process tree under a daemon it started.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { pathExists } from "@agentic/kernel";
import { FAKE_WORKER, FAKE_WORKER_CMD, instanceEnv } from "../verify/instances.js";
import { descendants, isRealVoiceWorkerOrUv } from "../verify/proc.js";

test("a flow cannot replace the fake worker or put uv back on PATH", () => {
  const env = instanceEnv({ AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["uv", "run", "--script", "voice_worker.py"]), PATH: "/somewhere", AGENTIC_MODEL_TOOLS: "1" });
  expect(env["AGENTIC_VOICE_WORKER_CMD"]).toBe(FAKE_WORKER_CMD);
  expect(JSON.parse(FAKE_WORKER_CMD)).toEqual([expect.stringMatching(/python3$/), FAKE_WORKER, "--fake"]);
  expect(env["AGENTIC_VOICE_PREWARM"]).toBe("0");
  expect(env["AGENTIC_MODEL_TOOLS"]).toBe("1");
  expect(env["UV_OFFLINE"]).toBe("1");
  const dirs = (env["PATH"] ?? "").split(":");
  expect(dirs).not.toContain("/somewhere");
  expect(dirs.filter((d) => pathExists(join(d, "uv")) || pathExists(join(d, "uvx")))).toEqual([]);
});

test("prewarm may be turned on, the worker stays the fake one", () => {
  expect(instanceEnv({ AGENTIC_VOICE_PREWARM: "1" })["AGENTIC_VOICE_PREWARM"]).toBe("1");
});

test("the real voice worker and uv run are recognised; the fake worker is not", () => {
  expect(isRealVoiceWorkerOrUv("uv run --script /repo/packages/voice-worker/voice_worker.py")).toBe(true);
  expect(isRealVoiceWorkerOrUv("/Users/x/.local/bin/uv run --no-project --with huggingface_hub==2.6.0 python -I -c x patriotyk/HolosTTS")).toBe(true);
  expect(isRealVoiceWorkerOrUv("/Users/x/.cache/uv/environments-v2/voice-worker/bin/python /repo/packages/voice-worker/voice_worker.py")).toBe(true);
  expect(isRealVoiceWorkerOrUv("/opt/homebrew/bin/python3 /repo/packages/voice-worker/voice_worker.py --fake")).toBe(false);
  expect(isRealVoiceWorkerOrUv("bun /repo/apps/daemon/src/index.ts")).toBe(false);
  expect(isRealVoiceWorkerOrUv("/usr/bin/fuv runner")).toBe(false);
});

test("descendants walks the whole tree under the roots, parents before children, nothing else", () => {
  const table = [
    { pid: 10, ppid: 1, command: "bun apps/daemon/src/index.ts" },
    { pid: 11, ppid: 10, command: "uv run --script voice_worker.py" },
    { pid: 12, ppid: 11, command: "python voice_worker.py" },
    { pid: 13, ppid: 12, command: "python -c resource_tracker" },
    { pid: 20, ppid: 1, command: "someone else's process" },
    { pid: 21, ppid: 20, command: "its child" },
  ];
  expect(descendants(table, [10]).map((p) => p.pid)).toEqual([11, 12, 13]);
  expect(descendants(table, [99])).toEqual([]);
});
