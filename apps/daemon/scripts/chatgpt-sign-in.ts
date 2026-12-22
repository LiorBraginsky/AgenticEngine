import { KEYCHAIN_SERVICE } from "../domains/secrets/index.js";
import { CHATGPT_HOST_ID_ACCOUNT, CHATGPT_OAUTH_ACCOUNT, chatgptLockPath, chunkedKeychainItem, keychainItem } from "../domains/models/index.js";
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
    try {
      Bun.spawn(["/usr/bin/open", url], { stdout: "ignore", stderr: "ignore" });
    } catch {
    }
  },
});

if (!result.ok) {
  process.stderr.write(`[chatgpt-sign-in] ${result.detail}\n`);
  process.exit(1);
}
process.stdout.write(`Signed in${result.email ? ` as ${result.email}` : ""}. Engine can now use your ChatGPT plan.\n`);
process.stdout.write("Restart the daemon if it is running, with e.g. AGENTIC_MODEL_BRAIN=chatgpt:gpt-6.2-sol\n");
