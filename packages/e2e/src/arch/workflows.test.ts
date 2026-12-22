import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { REPO_ROOT } from "../harness.js";

const WORKFLOWS = join(REPO_ROOT, ".github/workflows");
const PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const SCAN_STEP = "Scan this change (PR commits not in main, or full history of main)";

const PermissionsSchema = z.union([z.string(), z.record(z.string())]).nullish();
const StepSchema = z.object({ name: z.string().optional(), uses: z.string().optional(), run: z.string().optional(), env: z.record(z.string()).optional() });
const JobSchema = z.object({ uses: z.string().optional(), permissions: PermissionsSchema, steps: z.array(StepSchema).default([]) });
const WorkflowSchema = z.object({ permissions: PermissionsSchema, jobs: z.record(JobSchema) });

const workflows = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({ file, workflow: WorkflowSchema.parse(Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8"))) }));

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
});

describe("the secret scan of a pull request", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("a PR stacked on another branch is scanned together with that branch's commits", () => {
    const repo = mkdtempSync(join(tmpdir(), "secret-scan-"));
    dirs.push(repo);
    const env = { PATH: process.env.PATH ?? "", HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]): string => {
      const proc = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
      if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
      return proc.stdout.toString().trim();
    };
    const commit = (message: string): string => {
      git("commit", "--quiet", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD");
    };
    git("init", "--quiet", "--initial-branch=main");
    commit("on main");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const inBase = commit("on the stacked base");
    git("update-ref", "refs/remotes/origin/stacked-base", "HEAD");
    const inPr = commit("in the PR");

    const scanned = join(repo, "scanned.txt");
    writeFileSync(join(repo, "gitleaks"), `#!/bin/bash\nfor arg in "$@"; do case "$arg" in --log-opts=*) git rev-list \${arg#--log-opts=} >> "${scanned}";; esac; done\n`);
    chmodSync(join(repo, "gitleaks"), 0o755);

    const step = workflows.flatMap(({ workflow }) => Object.values(workflow.jobs).flatMap((job) => job.steps)).find(({ name }) => name === SCAN_STEP);
    if (step?.run === undefined) throw new Error(`no workflow step named "${SCAN_STEP}"`);
    const event: Record<string, string> = {
      "github.event_name": "pull_request",
      "github.event.pull_request.head.sha": inPr,
      "github.event.pull_request.base.sha": inBase,
      "github.event.pull_request.base.ref": "stacked-base",
      "github.base_ref": "stacked-base",
    };
    const fill = (text: string): string =>
      text.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_all, expression: string) => {
        const value = event[expression];
        if (value === undefined) throw new Error(`the scan step uses ${expression}, which this test does not know`);
        return value;
      });
    const stepEnv = Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, fill(value)]));
    const proc = Bun.spawnSync(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", fill(step.run)], {
      cwd: repo,
      env: { ...env, GITHUB_BASE_REF: "stacked-base", ...stepEnv },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.stderr.toString()).toBe("");
    expect(proc.exitCode).toBe(0);
    expect(readFileSync(scanned, "utf8").trim().split("\n")).toEqual([inPr, inBase]);
  });
});
