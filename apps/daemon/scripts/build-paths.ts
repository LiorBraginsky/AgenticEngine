import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;
export interface BuildPlace {
  home: string;
  repo: string;
}

const BETWEEN_FLAGS = "\x1f";
const PINNED_DOWNLOADS = ["Contents/Resources/bin", "Contents/Resources/model-server"];

export function withoutBuildPaths(env: Env, { home, repo }: BuildPlace): Record<string, string | undefined> {
  const given = env["CARGO_ENCODED_RUSTFLAGS"]?.split(BETWEEN_FLAGS) ?? env["RUSTFLAGS"]?.split(" ") ?? [];
  const flags = [...given.filter((f) => f !== ""), `--remap-path-prefix=${home}=~`, `--remap-path-prefix=${repo}=engine`];
  return { ...env, CARGO_ENCODED_RUSTFLAGS: flags.join(BETWEEN_FLAGS) };
}

export function filesWithBuildPaths(app: string, { home, repo }: BuildPlace): string[] {
  return readdirSync(app, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !PINNED_DOWNLOADS.some((dir) => file.startsWith(`${join(app, dir)}/`)))
    .filter((file) => {
      const bytes = readFileSync(file);
      return bytes.includes(`${home}/`) || bytes.includes(`${repo}/`);
    })
    .map((file) => relative(app, file))
    .sort();
}
