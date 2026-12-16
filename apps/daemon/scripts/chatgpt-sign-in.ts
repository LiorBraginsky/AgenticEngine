/**
 * chatgpt-sign-in — let Engine use your ChatGPT plan (Phase 2 S2c).
 *
 *   bun run --cwd apps/daemon chatgpt-sign-in [--new-account]
 *
 * Opens the browser at OpenAI's sign-in, waits (5 minutes at most) for the answer on a one-shot
 * listener at http://127.0.0.1:<random>/auth/callback, checks the ID token, and saves the
 * sign-in in the macOS Keychain (service agentic-engine, account CHATGPT_OAUTH). Then set
 * AGENTIC_MODEL_BRAIN=chatgpt:<model> (or pick "Sign in with ChatGPT" in Settings).
 *
 * Plan usage is documented by OpenAI for open-source and locally hosted apps. Nothing here
 * prints a token, code or verifier.
 */
import { KEYCHAIN_SERVICE } from "../domains/secrets/cloud-secrets.js";
import { chatgptLockPath } from "../domains/models/chatgpt-auth/file-lock.js";
import { CHATGPT_HOST_ID_ACCOUNT, CHATGPT_OAUTH_ACCOUNT, chunkedKeychainItem, keychainItem } from "../domains/models/chatgpt-auth/oauth-item-store.js";
import { openaiJwks, signIn } from "../domains/models/chatgpt-auth/sign-in.js";

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== "--new-account");
if (unknown.length > 0) {
  process.stderr.write("usage: chatgpt-sign-in [--new-account]\n");
  process.exit(2);
}

const result = await signIn({
  record: chunkedKeychainItem(CHATGPT_OAUTH_ACCOUNT),
  hostId: keychainItem(CHATGPT_HOST_ID_ACCOUNT),
  lockPath: chatgptLockPath(KEYCHAIN_SERVICE),
  jwks: () => openaiJwks(),
  newAccount: args.includes("--new-account"),
  openBrowser: (url) => {
    process.stdout.write("Opening your browser to sign in with ChatGPT.\nIf it does not open, paste this address into it:\n\n" + url + "\n\n");
    // Argument array, no shell. The URL holds only public values (client id, state, nonce,
    // PKCE challenge, host id): no token, so printing it is fine.
    try {
      Bun.spawn(["/usr/bin/open", url], { stdout: "ignore", stderr: "ignore" });
    } catch {
      // No `open` (not macOS): the printed address is enough.
    }
  },
});

if (!result.ok) {
  process.stderr.write(`[chatgpt-sign-in] ${result.detail}\n`);
  process.exit(1);
}
process.stdout.write(`Signed in${result.email ? ` as ${result.email}` : ""}. Engine can now use your ChatGPT plan.\n`);
process.stdout.write("Restart the daemon if it is running, with e.g. AGENTIC_MODEL_BRAIN=chatgpt:gpt-6.2-sol\n");
