import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { REPO_ROOT } from "../harness.js";

const WORKFLOWS = join(REPO_ROOT, ".github/workflows");
const PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const CHANGE_SCAN = "Scan this change (PR commits not in main, or full history of main)";
const ALL_BRANCHES_SCAN = "Scan every branch and tag";
const READS_SECRETS = /\$\{\{(?:(?!\}\})[\s\S])*\bsecrets\b/;

const PermissionsSchema = z.union([z.string(), z.record(z.string())]).nullish();
const ConditionsSchema = z.object({ if: z.unknown(), "continue-on-error": z.unknown() });
const StepSchema = ConditionsSchema.extend({ shell: z.string().optional(), with: z.record(z.unknown()).optional(), name: z.string().optional(), uses: z.string().optional(), run: z.string().optional(), env: z.record(z.string()).optional() });
const JobSchema = ConditionsSchema.extend({ uses: z.string().optional(), secrets: z.unknown(), permissions: PermissionsSchema, steps: z.array(StepSchema).default([]) });
const WorkflowSchema = z.object({ permissions: PermissionsSchema, jobs: z.record(JobSchema) });

const workflows = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => {
    const parsed = Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8"));
    return { file, parsed, workflow: WorkflowSchema.parse(parsed) };
  });

function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(textsIn) : [];
}

function writeScopes(permissions: z.infer<typeof PermissionsSchema>): string[] {
  if (permissions === undefined || permissions === null) return [];
  if (typeof permissions === "string") return permissions === "read-all" ? [] : [permissions];
  return Object.entries(permissions).filter(([, access]) => access !== "read" && access !== "none").map(([scope]) => scope);
}

describe("what the workflows may run and write", () => {
  test("every action is pinned to a full commit SHA", () => {
    const uses = workflows.flatMap(({ file, workflow }) =>
      Object.values(workflow.jobs).flatMap((job) => [job.uses, ...job.steps.map((step) => step.uses)].filter((u) => u !== undefined).map((u) => `${file}: ${u}`)),
    );
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.filter((line) => !PINNED_ACTION.test(line.slice(line.indexOf(": ") + 2)))).toEqual([]);
  });

  test("every workflow states its own token permissions, so none runs with the repository default", () => {
    expect(workflows.filter(({ workflow }) => workflow.permissions === undefined || workflow.permissions === null).map(({ file }) => file)).toEqual([]);
  });

  test("only two jobs hold a write permission, one scope each", () => {
    const grants = workflows.flatMap(({ file, workflow }) => [
      ...writeScopes(workflow.permissions).map((scope) => `${file}: ${scope}`),
      ...Object.entries(workflow.jobs).flatMap(([job, { permissions }]) => writeScopes(permissions).map((scope) => `${file} ${job}: ${scope}`)),
    ]);
    expect(grants.toSorted()).toEqual(["security.yml codeql: security-events", "security.yml dependency-review: pull-requests"]);
  });

  test("no workflow reads a repository secret or passes them on", () => {
    expect(workflows.flatMap(({ file, parsed }) => textsIn(parsed).filter((text) => READS_SECRETS.test(text)).map((text) => `${file}: ${text}`))).toEqual([]);
    expect(workflows.flatMap(({ file, workflow }) => Object.entries(workflow.jobs).filter(([, job]) => job.secrets !== undefined).map(([job]) => `${file} ${job}`))).toEqual([]);
  });
});

describe("the secret scans", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function jobWith(stepName: string) {
    const job = workflows.flatMap(({ workflow }) => Object.values(workflow.jobs)).find(({ steps }) => steps.some(({ name }) => name === stepName));
    const step = job?.steps.find(({ name }) => name === stepName);
    if (job === undefined || step?.run === undefined) throw new Error(`no workflow step named "${stepName}"`);
    return { job, step, run: step.run, env: step.env ?? {} };
  }

  function history() {
    const dir = mkdtempSync(join(tmpdir(), "secret-scan-"));
    dirs.push(dir);
    const env = { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]): string => {
      const proc = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
      if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
      return proc.stdout.toString().trim();
    };
    const commit = (message: string, branch: string): string => {
      git("commit", "--quiet", "--allow-empty", "-m", message);
      git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
      return git("rev-parse", "HEAD");
    };
    git("init", "--quiet", "--initial-branch=main");
    const firstOnMain = commit("first on main", "main");
    git("checkout", "--quiet", "--detach");
    const unrelated = commit("on an unrelated branch", "unrelated");
    git("checkout", "--quiet", "main");
    const lastOnMain = commit("last on main", "main");
    git("checkout", "--quiet", "--detach");
    const inBase = commit("on the stacked base", "stacked-base");
    const inPr = commit("in the PR", "pr");

    const scanned = join(dir, "scanned.txt");
    writeFileSync(
      join(dir, "gitleaks"),
      `#!/bin/bash\nrange=--all\nfor arg in "$@"; do case "$arg" in --log-opts=*) range="\${arg#--log-opts=}";; esac; done\ngit rev-list $range >> "${scanned}"\nexit "\${LEAK_EXIT:-0}"\n`,
    );
    chmodSync(join(dir, "gitleaks"), 0o755);

    const runStep = (stepName: string, eventName: "pull_request" | "push", gitleaksExit = 0): number => {
      git("checkout", "--quiet", eventName === "push" ? "main" : inPr);
      const { step, run, env: declaredEnv } = jobWith(stepName);
      const pull = {
        "github.event.pull_request.head.sha": inPr,
        "github.event.pull_request.base.sha": inBase,
        "github.event.pull_request.base.ref": "stacked-base",
        "github.base_ref": "stacked-base",
      };
      const event: Record<string, string> = { "github.event_name": eventName, ...Object.fromEntries(Object.entries(pull).map(([k, v]) => [k, eventName === "push" ? "" : v])) };
      const fill = (text: string): string =>
        text.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_all, expression: string) => {
          const value = event[expression];
          if (value === undefined) throw new Error(`the scan step uses ${expression}, which this test does not know`);
          return value;
        });
      const stepEnv = Object.fromEntries(Object.entries(declaredEnv).map(([name, value]) => [name, fill(value)]));
      const proc = Bun.spawnSync([...(step.shell === "bash" ? ["bash", "--noprofile", "--norc", "-eo", "pipefail"] : ["bash", "-e"]), "-c", fill(run)], {
        cwd: dir,
        env: { ...env, GITHUB_BASE_REF: event["github.base_ref"], ...stepEnv, LEAK_EXIT: String(gitleaksExit) },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proc.stderr.toString()).toBe("");
      if (proc.exitCode === null) throw new Error(`the scan step was killed by ${proc.signalCode}`);
      return proc.exitCode;
    };
    const scan = (stepName: string, eventName: "pull_request" | "push"): string[] => {
      expect(runStep(stepName, eventName)).toBe(0);
      return readFileSync(scanned, "utf8").trim().split("\n").toSorted();
    };
    return { firstOnMain, unrelated, lastOnMain, inBase, inPr, scan, runStep };
  }

  test("nothing turns a scan off or lets it fail quietly: the only condition is that all branches are not scanned on a pull request", () => {
    const conditionsOf = (name: string) => {
      const { job, step } = jobWith(name);
      return [job, step].map((part) => ({ if: part.if, continueOnError: part["continue-on-error"] }));
    };
    const always = { if: undefined, continueOnError: undefined };
    expect(conditionsOf(CHANGE_SCAN)).toEqual([always, always]);
    expect(conditionsOf(ALL_BRANCHES_SCAN)).toEqual([{ ...always, if: "github.event_name != 'pull_request'" }, always]);
  });

  test("a leak that gitleaks finds makes the step fail", () => {
    const { runStep } = history();
    expect(runStep(CHANGE_SCAN, "pull_request", 1)).not.toBe(0);
    expect(runStep(CHANGE_SCAN, "push", 1)).not.toBe(0);
    expect(runStep(ALL_BRANCHES_SCAN, "push", 1)).not.toBe(0);
  });

  test("a PR stacked on another branch is scanned together with that branch's commits, and no unrelated branch is", () => {
    const { inBase, inPr, scan } = history();
    expect(scan(CHANGE_SCAN, "pull_request")).toEqual([inBase, inPr].toSorted());
  });

  test("a push to main scans the whole history of main", () => {
    const { firstOnMain, lastOnMain, scan } = history();
    expect(scan(CHANGE_SCAN, "push")).toEqual([firstOnMain, lastOnMain].toSorted());
  });

  test("the scan of all branches reaches every branch on a push to main", () => {
    const { firstOnMain, lastOnMain, unrelated, inBase, inPr, scan } = history();
    expect(scan(ALL_BRANCHES_SCAN, "push")).toEqual([firstOnMain, lastOnMain, unrelated, inBase, inPr].toSorted());
  });

  test("both scans check out the full history", () => {
    for (const name of [CHANGE_SCAN, ALL_BRANCHES_SCAN]) {
      const checkouts = jobWith(name).job.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
      expect(checkouts.map((step) => step.with?.["fetch-depth"])).toEqual([0]);
    }
  });
});
