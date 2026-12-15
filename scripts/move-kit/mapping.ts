/**
 * Stage 2 move: where every folder and loose file of packages/daemon goes. Pure data.
 * A folder entry moves the whole folder; a file entry moves one file. No two entries overlap.
 */

export interface MapEntry {
  readonly from: string;
  readonly to: string;
}

/** The package that moves. Its folder as a whole becomes the new package folder. */
export const PACKAGE_MOVE: MapEntry = { from: "packages/daemon", to: "apps/daemon" };

/** Folder that holds the domain folders after the move (layout.ts daemonRoot). */
export const NEW_DOMAIN_ROOT = "apps/daemon/domains";

/** Never changed by the kit, not a byte. */
export const FROZEN_ROOTS: readonly string[] = ["packages/protocol"];

/** The kit itself: its own path strings are data about the move, never rewritten. */
export const KIT_ROOT = "scripts/move-kit";

const PKG = "packages/daemon";
const SRC = "packages/daemon/src";
const APP = "apps/daemon/src";
const DOM = "apps/daemon/domains";

/** Loose files of packages/daemon/src that stay app level. */
const APP_FILES = [
  "cors.ts",
  "daemon.test.ts",
  "data-dir.ts",
  "dismiss-on-close.daemon.test.ts",
  "early-ack.daemon.test.ts",
  "external-agents.daemon.test.ts",
  "index.ts",
  "lifecycle.process.test.ts",
  "lifecycle.test.ts",
  "lifecycle.ts",
  "log-guard.process.test.ts",
  "log-guard.test.ts",
  "log-guard.ts",
  "log-guard.wiring.test.ts",
  "mock-agent.daemon.test.ts",
  "multi-turn-per-socket.daemon.test.ts",
  "origin.test.ts",
  "origin.ts",
  "request-failed.daemon.test.ts",
  "stop-waits-for-dismiss.daemon.test.ts",
];

/** Loose agent-loop files of packages/daemon/src. */
const AGENT_FILES = ["mock-agent.test.ts", "mock-agent.ts", "session.test.ts", "session.ts", "turn-trace.test.ts", "turn-trace.ts"];

/** Domain folders of packages/daemon/src and their folder under the new domain root. */
const DOMAIN_FOLDERS: readonly [string, string][] = [
  ["bridge", "external-agents/bridge"],
  ["connectors", "connectors"],
  ["evals", "evals"],
  ["memory", "memory"],
  ["models", "models/models"],
  ["proactivity", "routines/proactivity"],
  ["projects", "external-agents/projects"],
  ["providers", "models/providers"],
  ["rituals", "routines/rituals"],
  ["secrets", "secrets"],
  ["settings", "settings"],
  ["voice", "voice"],
];

export const MAPPING: readonly MapEntry[] = [
  { from: `${PKG}/package.json`, to: "apps/daemon/package.json" },
  { from: `${PKG}/tsconfig.json`, to: "apps/daemon/tsconfig.json" },
  { from: `${PKG}/scripts`, to: "apps/daemon/scripts" },
  ...APP_FILES.map((f) => ({ from: `${SRC}/${f}`, to: `${APP}/${f}` })),
  ...AGENT_FILES.map((f) => ({ from: `${SRC}/${f}`, to: `${DOM}/agent/${f}` })),
  ...DOMAIN_FOLDERS.map(([from, to]) => ({ from: `${SRC}/${from}`, to: `${DOM}/${to}` })),
];

/**
 * Config files whose path lists the kit rewrites, as they are named after the move. verify-pure
 * allows these to change string lists; every other file may change path strings only.
 */
export const CONFIG_FILES: readonly string[] = [
  "tsconfig.json",
  "eslint.config.js",
  "package.json",
  "bun.lock",
  "apps/daemon/package.json",
  "apps/daemon/tsconfig.json",
  "packages/e2e/src/arch/layout.ts",
];

/** Config files matched by pattern (workflow path filters, Tauri configs). */
export const CONFIG_PATTERNS: readonly RegExp[] = [/^\.github\/workflows\/[^/]+\.ya?ml$/, /^apps\/overlay\/src-tauri\/[^/]+\.json$/];

/** The architecture baseline: rewritten through the mapping, entry counts per rule kept. */
export const BASELINE_FILE = "packages/e2e/src/arch/baseline.json";
export const LAYOUT_FILE = "packages/e2e/src/arch/layout.ts";
