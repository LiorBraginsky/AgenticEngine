import { hostEnv, isDirectory, listFolder, pathEntry, pathExists, readText, realPath } from "@agentic/kernel";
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

export function gitIdentity(home: string): string {
  const found = IDENTITY_FILES.map((name) => join(home, name)).flatMap((path) => {
    try {
      return pathExists(path) ? [identityIn(readText(path))] : [];
    } catch {
      return [];
    }
  });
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
