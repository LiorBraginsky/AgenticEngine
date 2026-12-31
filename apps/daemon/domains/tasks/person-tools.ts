import { hostEnv, isDirectory, listFolder, pathEntry, readTextAsync, realPath } from "@agentic/kernel";
import { delimiter, isAbsolute, join } from "node:path";
import { isUnder } from "./places.js";

const IDENTITY_FILES = [".config/git/config", ".gitconfig"];

function identityIn(text: string): { name?: string; email?: string } {
  const found: { name?: string; email?: string } = {};
  let section = "";
  for (const line of text.split("\n")) {
    const header = /^\s*\[([^\]]*)\]\s*$/.exec(line);
    if (header) section = header[1]!.trim().toLowerCase();
    const entry = section === "user" ? /^\s*(name|email)\s*=\s*(?:"([^"\\]*)"|([^"\\#;]*?))\s*(?:[#;].*)?$/i.exec(line) : null;
    const value = entry?.[2] ?? entry?.[3];
    if (entry && value) found[entry[1]!.toLowerCase() as "name" | "email"] = value;
  }
  return found;
}

const IDENTITY_WAIT_MS = 1_000;
const reading = new Map<string, Promise<string>>();

function readOnce(path: string): Promise<string> {
  const read = reading.get(path) ?? readTextAsync(path).finally(() => reading.delete(path));
  reading.set(path, read);
  return read;
}

export async function gitIdentity(home: string, read = readOnce, waitMs = IDENTITY_WAIT_MS): Promise<string> {
  const late = Promise.withResolvers<object>();
  const timer = setTimeout(() => late.resolve({}), waitMs);
  const found = await Promise.all(IDENTITY_FILES.map((name) => Promise.race([read(join(home, name)).then(identityIn, () => ({})), late.promise])));
  clearTimeout(timer);
  const { name, email }: { name?: string; email?: string } = Object.assign({}, ...found);
  const lines = [name === undefined ? [] : [`\tname = "${name}"`], email === undefined ? [] : [`\temail = "${email}"`]].flat();
  return lines.length === 0 ? "" : `[user]\n${lines.join("\n")}\n`;
}

export function toolFoldersOf(home: string, dataDir: string, path = hostEnv()["PATH"] ?? ""): string[] {
  const hidden = isDirectory(home) ? listFolder(home).flatMap((e) => (e.kind === "folder" && e.name.startsWith(".") ? [join(home, e.name, "bin")] : [])) : [];
  const listed = path.split(delimiter).filter((folder) => isAbsolute(folder) && isUnder(folder, home));
  return [...new Set([...listed, ...hidden])].filter(
    (folder) => !folder.includes(delimiter) && pathEntry(folder)?.kind === "folder" && realPath(folder) === folder && folder !== home && !isUnder(folder, dataDir) && !isUnder(dataDir, folder),
  );
}
