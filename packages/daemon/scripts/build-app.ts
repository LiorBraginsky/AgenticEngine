/**
 * Build the Mac app: `tauri build` with tauri.bundle.conf.json, signed with a stable identity
 * when this Mac has one (see build-app-signing.ts and scripts/mac-signing-setup.sh).
 *
 *   bun run build:app        (repo root; runs build:sidecar first)
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_SIGNING_NAME, chooseSigningIdentity } from "./build-app-signing.js";

const overlayDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps/overlay");

function listIdentities(): string | null {
  if (process.platform !== "darwin") return null;
  const p = Bun.spawnSync(["security", "find-identity", "-v", "-p", "codesigning"], { stdout: "pipe", stderr: "ignore" });
  return p.exitCode === 0 ? p.stdout.toString() : null;
}

const choice = chooseSigningIdentity(process.env, listIdentities());
const env: Record<string, string | undefined> = { ...process.env };
if (choice.source === "ad-hoc") {
  delete env["APPLE_SIGNING_IDENTITY"];
  if (process.platform === "darwin") {
    console.log(
      `[build-app] signing ad hoc: macOS will ask for Microphone/Accessibility again after this build.\n` +
        `[build-app] To keep the grants across builds, run once: scripts/mac-signing-setup.sh`,
    );
  }
} else {
  env["APPLE_SIGNING_IDENTITY"] = choice.identity;
  const what = choice.source === "local-cert" ? `"${LOCAL_SIGNING_NAME}"` : "APPLE_SIGNING_IDENTITY";
  console.log(`[build-app] signing with ${what} (${choice.identity})`);
}

const p = Bun.spawnSync(["bun", "run", "build:app"], { cwd: overlayDir, env, stdout: "inherit", stderr: "inherit" });
process.exit(p.exitCode ?? 1);
