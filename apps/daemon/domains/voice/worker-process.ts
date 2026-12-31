import { hostEnv, startProcess } from "@agentic/kernel";

export function spawnWorker(cmd: string[], modelsOnDiskOnly: boolean) {
  const env = Object.fromEntries(Object.entries(hostEnv()).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])));
  return startProcess(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...env, ...(modelsOnDiskOnly ? { HF_HUB_OFFLINE: "1" } : {}) } });
}
