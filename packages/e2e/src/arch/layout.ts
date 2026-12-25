export interface Layout {
  daemonRoot: string;
  domains: readonly string[];
  nonDomains: readonly string[];
  domainOrder?: readonly string[];
  appRoot?: string;
  appFolders?: readonly string[];
  packageFolders?: readonly string[];
  overlayApp: string;
  daemonPackage: string;
  contracts: readonly string[];
  kernel?: string;
  kernelDoor?: string;
  adapters?: readonly string[];
  vendorListFolders?: readonly string[];
  sourceRoots: readonly string[];
  scanRootFiles: boolean;
  generatedDirs: readonly string[];
  allowedDocs: readonly string[];
  allowedDocFolders: readonly string[];
  allowedDocTrees: readonly string[];
  rulesDoc: string;
  rulesDocMaxLines: number;
  rootTsconfig: string;
  overlayTsconfig: string;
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
    "screen",
    "secrets",
    "settings",
    "tasks",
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
    "screen",
    "voice",
    "bridge",
    "proactivity",
    "projects",
    "tasks",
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
  adapters: ["apps/daemon/domains/models/adapters", "apps/daemon/domains/models/chatgpt-auth", "test-setup/model-fakes"],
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
