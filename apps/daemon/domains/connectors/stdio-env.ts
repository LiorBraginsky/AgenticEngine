import { hostEnv, hostExecPath, resolveDataDir } from "@agentic/kernel";
import { engineExamplesArgs } from "./examples/engine-examples-server.js";

const BASE_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG"] as const;

function isEngineExamples(transport: { command: string; args: string[] }): boolean {
  const own = engineExamplesArgs();
  return transport.command === hostExecPath() && transport.args.length === own.length && transport.args.every((a, i) => a === own[i]);
}

export function stdioEnv(transport: { command: string; args: string[] }): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of BASE_ENV_KEYS) {
    const v = hostEnv()[k];
    if (v !== undefined) env[k] = v;
  }
  if (isEngineExamples(transport)) env["AGENTIC_DATA_DIR"] = resolveDataDir();
  return env;
}
