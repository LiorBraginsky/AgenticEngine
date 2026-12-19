/**
 * The only file of the architecture check that knows repo paths. A move of folders rewrites this
 * file and nothing else in packages/e2e/src/arch/. All paths are repo-relative, with "/" separators.
 */

export interface Layout {
  /** Folder that holds the daemon domain folders. Files directly in it are app level. */
  daemonRoot: string;
  /** Domain folder names under daemonRoot. */
  domains: readonly string[];
  /** Folders under daemonRoot that are explicitly not domains (R10: every folder is one or the other). */
  nonDomains: readonly string[];
  /** Domain order, lowest first: a domain imports only domains below it (R11). Every domain is listed. */
  domainOrder?: readonly string[];
  /** Folder of the daemon's app-level files. R10: it holds no folder unless listed in appFolders. */
  appRoot?: string;
  /** Folders allowed under appRoot (R10). */
  appFolders?: readonly string[];
  /** Folders allowed directly under daemonPackage (R10), when set. */
  packageFolders?: readonly string[];
  /** The overlay app and the daemon package as whole folders: neither imports the other (R3). */
  overlayApp: string;
  daemonPackage: string;
  /** Contracts packages: shared schemas between processes. Each imports no file outside itself (R3). */
  contracts: readonly string[];
  /** The kernel package: it imports only contracts packages (R3), and is the one home of platform access (R4). */
  kernel?: string;
  /** The kernel's entry file: the one kernel file a file outside the kernel may import (R12). */
  kernelDoor?: string;
  /** Adapter folders: the only home of vendor names in source code (R14). */
  adapters?: readonly string[];
  /** Folders R14 skips: the architecture checker, which has to name the vendors to find them. */
  vendorListFolders?: readonly string[];
  /** Folders whose tracked source files are scanned, and where no tracked symlink may live (R10). */
  sourceRoots: readonly string[];
  /** Source files directly in the repo root are scanned too. */
  scanRootFiles: boolean;
  /**
   * Generated build output, by path segment(s), never scanned: only directly in the repo root, in a
   * source root, or in a package folder directly under a source root (see isGenerated in graph.ts).
   */
  generatedDirs: readonly string[];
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
  daemonRoot: "apps/daemon/domains",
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
  nonDomains: [],
  domainOrder: [
    "secrets",
    "models",
    "memory",
    "connectors",
    "settings",
    "providers",
    "voice",
    "bridge",
    "proactivity",
    "projects",
    "rituals",
    "evals",
  ],
  appRoot: "apps/daemon/src",
  appFolders: [],
  packageFolders: ["domains", "scripts", "src"],
  overlayApp: "apps/overlay",
  daemonPackage: "apps/daemon",
  contracts: ["packages/contracts", "packages/protocol", "packages/voice-wire"],
  kernel: "packages/kernel",
  kernelDoor: "packages/kernel/src/index.ts",
  adapters: ["apps/daemon/domains/models/adapters", "apps/daemon/domains/models/chatgpt-auth", "apps/daemon/domains/models/testing"],
  vendorListFolders: ["packages/e2e/src/arch"],
  sourceRoots: ["packages", "apps", "scripts", "test-setup"],
  scanRootFiles: true,
  generatedDirs: ["node_modules", "dist", "build", "out", "src-tauri/target", "src-tauri/gen"],
  allowedDocs: [
    "ARCHITECTURE.md",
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
