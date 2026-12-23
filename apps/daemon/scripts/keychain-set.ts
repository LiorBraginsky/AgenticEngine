import { createSecretStore, KEYCHAIN_SERVICE, secretNameForProvider } from "../domains/secrets/index.js";

const target = secretNameForProvider(process.argv[2]);
if (!target.ok) {
  process.stderr.write(`[keychain-set] ERROR: ${target.detail}\n`);
  process.exit(2);
}
const account = target.name;

process.stderr.write(
  `\n[keychain-set] Writing ${account} to macOS Keychain\n` +
  `  service : ${KEYCHAIN_SERVICE}\n` +
  `  account : ${account}\n\n` +
  `Paste the API key and press Enter (input is hidden; never in shell history or argv):\n`,
);

async function readFirstLine(): Promise<string> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of Bun.stdin.stream()) {
    buf += decoder.decode(chunk, { stream: true });
    const nl = buf.indexOf("\n");
    if (nl !== -1) return buf.slice(0, nl);
  }
  return buf + decoder.decode();
}

function readHiddenLine(): Promise<string> {
  const stdin = process.stdin;
  return new Promise((resolve) => {
    let buf = "";
    const finish = (value: string | null): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      if (value === null) {
        process.stderr.write("[keychain-set] aborted — nothing written.\n");
        process.exit(130);
      }
      resolve(value);
    };
    const onData = (chunk: Buffer): void => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return finish(buf);
        if (ch === "\u0003" || ch === "\u0004") return finish(null);
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

const rawValue = (process.stdin.isTTY ? await readHiddenLine() : await readFirstLine()).trim();
if (!rawValue) {
  process.stderr.write("[keychain-set] ERROR: empty value — nothing written.\n");
  process.exit(1);
}

const result = await createSecretStore().set(account, rawValue);
if (!result.ok) {
  process.stderr.write(
    `[keychain-set] ERROR: ${result.detail}\n` +
    `  If Keychain asked for permission, open Keychain Access.app, grant it, then retry.\n`,
  );
  process.exit(1);
}

process.stdout.write(
  `\n[keychain-set] SUCCESS — key written to macOS Keychain.\n` +
  `  service : ${KEYCHAIN_SERVICE}\n` +
  `  account : ${account}\n\n` +
  `To verify the item was stored correctly, run:\n` +
  `  /usr/bin/security find-generic-password -s ${KEYCHAIN_SERVICE} -a ${account} -w\n\n` +
  `The daemon reads this item on first use. A running daemon keeps the old key until the provider refuses it; restart it to use the new one at once.\n`,
);

process.exit(0);
