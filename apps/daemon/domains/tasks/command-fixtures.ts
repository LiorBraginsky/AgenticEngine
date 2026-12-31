import { startProcessGroup, type Sandbox, type SandboxOptions } from "@agentic/kernel";
import type { TasksDeps } from "./feature.js";
import { noTalk } from "./tool-fixtures.js";

export interface Ran {
  argv: readonly string[];
  options: SandboxOptions;
}

export function openDoor(ran: Ran[] = [], instead: (argv: readonly string[]) => readonly string[] = (argv) => argv): Sandbox {
  return {
    runSandboxed(argv, options) {
      ran.push({ argv, options });
      const { cwd, work, home, tmp } = options;
      const group = startProcessGroup([...instead(argv)], {
        cwd: cwd ?? work,
        env: { ...options.env, PATH: "/usr/bin:/bin", HOME: home, TMPDIR: tmp },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      return { ok: true, group };
    },
  };
}

export const unused = {
  rules: () => [],
  connectors: {
    list: () => Promise.resolve([]),
    find: () => undefined,
    call: () => Promise.resolve({ sent: false, problem: "none" }),
    allow: () => false,
    away: () => undefined,
  },
  planConsent: () => undefined,
  aiName: ({ model }) => model,
  aiNames: (ref) => ({ name: ref, service: "Fake", local: false }),
  keyMissing: () => false,
  myModels: () => [],
  savePlanConsent: () => false,
  serverLabel: () => undefined,
  saveMode: () => false,
  toolSupport: () => Promise.resolve("no"),
  says: noTalk,
} satisfies Partial<TasksDeps>;
