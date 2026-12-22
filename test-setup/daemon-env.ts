import { join } from "node:path";
import { hostEnv, pathExists } from "../packages/kernel/src/index.js";
import { isolatedChildEnv } from "./keychain-guard.js";

type Env = Record<string, string | undefined>;

export interface DaemonPlace {
  home: string;
  dataDir: string;
  port: number;
  live?: boolean;
}

export function pathWithoutUv(path: string = hostEnv().PATH ?? ""): string {
  return path.split(":").filter((d) => d !== "" && !pathExists(join(d, "uv")) && !pathExists(join(d, "uvx"))).join(":");
}

function inheritedEnv(): Env {
  return Object.fromEntries(Object.entries(hostEnv()).filter(([k]) => k !== "LLM_PROVIDER" && !k.startsWith("AGENTIC_") && !k.endsWith("_API_KEY")));
}

export function daemonEnv(place: DaemonPlace, extra: Env = {}): Env {
  const shared = {
    HOME: place.home,
    AGENTIC_DATA_DIR: place.dataDir,
    AGENTIC_DAEMON_PORT: String(place.port),
    TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  if (place.live === true) return { ...inheritedEnv(), ...shared, ...extra };
  return isolatedChildEnv({ PATH: pathWithoutUv(), UV_OFFLINE: "1", HF_HUB_OFFLINE: "1", EMBEDDING_PROVIDER: "none", ...shared, ...extra });
}
