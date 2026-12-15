/**
 * The only file of the architecture check that knows repo paths. A move of folders rewrites this
 * file and nothing else in packages/e2e/src/arch/. All paths are repo-relative, with "/" separators.
 */

export interface Layout {
  /** Folder that holds the daemon domain folders. Files directly in it are app level. */
  daemonRoot: string;
  /** Domain folder names under daemonRoot. */
  domains: readonly string[];
  /** Root of the overlay app source. */
  overlayRoot: string;
  /** Contracts packages: shared schemas between processes. */
  contracts: readonly string[];
  /** Markdown files allowed by R6, by exact path. */
  allowedDocs: readonly string[];
  /** Markdown files allowed by R6, by folder: files directly in the folder. */
  allowedDocFolders: readonly string[];
  /** Markdown files allowed by R6, by folder: files at any depth. */
  allowedDocTrees: readonly string[];
  /** The rules file with a fixed line cap (R6). */
  rulesDoc: string;
  rulesDocMaxLines: number;
  /** Root tsconfig and overlay tsconfig, counted by R7. */
  rootTsconfig: string;
  overlayTsconfig: string;
  /** Folders whose *.test.ts files R7 counts. */
  testRoots: readonly string[];
}

export const layout: Layout = {
  daemonRoot: "packages/daemon/src",
  domains: [
    "bridge",
    "connectors",
    "evals",
    "memory",
    "models",
    "proactivity",
    "projects",
    "providers",
    "rituals",
    "secrets",
    "settings",
    "voice",
  ],
  overlayRoot: "apps/overlay/src",
  contracts: ["packages/protocol", "packages/voice-wire"],
  allowedDocs: [
    "README.md",
    "CLAUDE.md",
    "GOTCHAS.md",
    "RUNNING.md",
    "SECURITY.md",
    "apps/overlay/README.md",
    "packages/voice-worker/README.md",
  ],
  allowedDocFolders: ["orchestration/docs/adr"],
  allowedDocTrees: [".claude"],
  rulesDoc: "CLAUDE.md",
  rulesDocMaxLines: 80,
  rootTsconfig: "tsconfig.json",
  overlayTsconfig: "apps/overlay/tsconfig.json",
  testRoots: ["packages", "apps"],
};
