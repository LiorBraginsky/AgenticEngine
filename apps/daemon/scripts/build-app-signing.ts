export const LOCAL_SIGNING_NAME = "AgenticEngine Local Signing";

export type SigningChoice =
  | { identity: string; source: "env" | "local-cert" }
  | { identity: null; source: "ad-hoc" };

export function findIdentityHash(findIdentityOutput: string, name = LOCAL_SIGNING_NAME): string | null {
  for (const line of findIdentityOutput.split("\n")) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.*)"\s*$/.exec(line);
    if (m?.[2] === name) return m[1] ?? null;
  }
  return null;
}

export function chooseSigningIdentity(
  env: Readonly<Record<string, string | undefined>>,
  findIdentityOutput: string | null,
): SigningChoice {
  if (env["AGENTIC_SIGNING"] === "adhoc") return { identity: null, source: "ad-hoc" };
  const fromEnv = env["APPLE_SIGNING_IDENTITY"];
  if (fromEnv) return { identity: fromEnv, source: "env" };
  const hash = findIdentityOutput === null ? null : findIdentityHash(findIdentityOutput);
  return hash === null ? { identity: null, source: "ad-hoc" } : { identity: hash, source: "local-cert" };
}

export const TAURI_APPLE_VARS = [
  "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID",
  "APPLE_API_KEY", "APPLE_API_ISSUER", "APPLE_API_KEY_PATH",
] as const;

export function signingEnv(
  choice: SigningChoice,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  if (choice.source === "env") return out;
  delete out["APPLE_SIGNING_IDENTITY"];
  if (choice.source === "local-cert") {
    for (const k of TAURI_APPLE_VARS) delete out[k];
    out["APPLE_SIGNING_IDENTITY"] = choice.identity;
  }
  return out;
}
