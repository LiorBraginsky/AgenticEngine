/**
 * Which identity `bun run build:app` signs the Mac app with. Pure helpers for build-app.ts.
 *
 * An ad-hoc signature is a hash of the binary, so every build looks like a new app to macOS and
 * it drops the Microphone and Accessibility grants. scripts/mac-signing-setup.sh makes one
 * self-signed certificate per Mac; signing every build with it keeps the app's designated
 * requirement (bundle id + certificate) stable, so the grants survive rebuilds.
 *
 * Order: APPLE_SIGNING_IDENTITY when the caller set it (Tauri's own variable, e.g. a real
 * Developer ID later) → our local certificate, by SHA-1 → ad hoc (CI, Linux, setup not run).
 * AGENTIC_SIGNING=adhoc forces ad hoc.
 */

export const LOCAL_SIGNING_NAME = "AgenticEngine Local Signing";

export type SigningChoice =
  | { identity: string; source: "env" | "local-cert" }
  | { identity: null; source: "ad-hoc" };

/** The SHA-1 of the valid identity named exactly `name` in `security find-identity -v` output. */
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
