import { hostEnv } from "../platform/host.js";

const allowed: ReadonlySet<string> = new Set([
  "tauri://localhost",
  "http://tauri.localhost",
]);
const DEV_ORIGIN = "http://localhost:1420";

function readOnlyView(set: ReadonlySet<string>): ReadonlySet<string> {
  const view = new Set(set);
  const refuse = (): never => {
    throw new TypeError("the Origin allowlist is read-only");
  };
  for (const name of ["add", "delete", "clear"]) Object.defineProperty(view, name, { value: refuse });
  return Object.freeze(view);
}

export const ALLOWED_ORIGINS: ReadonlySet<string> = readOnlyView(allowed);

export function isOriginAllowed(origin: string | null): boolean {
  if (origin === null) return false;
  return allowed.has(origin) || (origin === DEV_ORIGIN && hostEnv().AGENTIC_ENV === "dev");
}
