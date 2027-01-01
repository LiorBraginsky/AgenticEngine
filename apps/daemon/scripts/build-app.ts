import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { LOCAL_SIGNING_NAME, chooseSigningIdentity, signingEnv } from "./build-app-signing.js";
import { filesWithBuildPaths, withoutBuildPaths } from "./build-paths.js";

const overlayDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps/overlay");
const place = { home: homedir(), repo: resolve(overlayDir, "../..") };

function listIdentities(): string | null {
  if (process.platform !== "darwin") return null;
  const p = Bun.spawnSync(["security", "find-identity", "-v", "-p", "codesigning"], { stdout: "pipe", stderr: "ignore" });
  return p.exitCode === 0 ? p.stdout.toString() : null;
}

const choice = chooseSigningIdentity(process.env, listIdentities());
const env = withoutBuildPaths(signingEnv(choice, process.env), place);
if (choice.source === "ad-hoc") {
  if (process.platform === "darwin") {
    console.log(
      `[build-app] signing ad hoc: macOS will ask for Microphone/Accessibility again after this build.\n` +
        `[build-app] To keep the grants across builds, run once: scripts/mac-signing-setup.sh`,
    );
  }
} else {
  const what = choice.source === "local-cert" ? `"${LOCAL_SIGNING_NAME}"` : "APPLE_SIGNING_IDENTITY";
  console.log(`[build-app] signing with ${what} (${choice.identity})`);
}

const p = Bun.spawnSync([process.execPath, "run", "build:app"], { cwd: overlayDir, env, stdout: "inherit", stderr: "inherit" });
if (p.exitCode !== 0) process.exit(p.exitCode ?? 1);

const leaking = filesWithBuildPaths(resolve(overlayDir, "src-tauri/target/release/bundle/macos/Engine.app"), place);
if (leaking.length > 0) {
  console.error(`[build-app] these files of Engine.app hold folder paths of this Mac: ${leaking.join(", ")}. Do not give this build to anyone.`);
  process.exit(1);
}
