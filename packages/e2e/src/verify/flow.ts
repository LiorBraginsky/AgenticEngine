import { join } from "node:path";
import { listFiles, pathExists, readText } from "@agentic/kernel";
import type { Page } from "playwright-core";
import { say, writeJson, writeText, type Run } from "./run.js";

export class Blocked extends Error {}

export type Verdict = "PASS" | "FAIL" | "BLOCKED";

export interface FlowResult {
  flow: string;
  verdict: Verdict;
  checks: { name: string; ok: boolean; detail: string }[];
  error?: string;
  evidence: string;
  seconds: number;
}

export class FlowCtx {
  readonly checks: FlowResult["checks"] = [];
  private readonly notes: string[] = [];
  readonly dir: string;

  constructor(readonly flow: string, run: Run) {
    this.dir = run.flowDir(flow);
  }

  note(line: string): void {
    this.notes.push(`${new Date().toISOString()} ${line}`);
    say(`${this.flow}: ${line}`);
    writeText(join(this.dir, "steps.log"), `${this.notes.join("\n")}\n`);
  }

  check(name: string, ok: boolean, detail: unknown = ""): boolean {
    const d = typeof detail === "string" ? detail : JSON.stringify(detail);
    this.checks.push({ name, ok, detail: d.slice(0, 600) });
    this.note(`${ok ? "PASS" : "FAIL"}  ${name}${d ? `  (${d.slice(0, 200)})` : ""}`);
    return ok;
  }

  json(name: string, value: unknown): void {
    writeJson(join(this.dir, name), value);
  }

  text(name: string, value: string): void {
    writeText(join(this.dir, name), value);
  }

  async shot(page: Page, name: string): Promise<void> {
    await page.screenshot({ path: join(this.dir, `${name}.png`) });
    const aria = await page.locator("body").ariaSnapshot().catch((e: unknown) => `aria snapshot failed: ${String(e)}`);
    writeText(join(this.dir, `${name}.aria.txt`), `${aria}\n`);
    this.note(`screenshot ${name}.png`);
  }

  keepDataFiles(dataDir: string): void {
    for (const f of ["settings.json", "connectors.json"]) {
      const p = join(dataDir, f);
      if (pathExists(p)) writeText(join(this.dir, `data-${f}`), readText(p));
    }
    for (const f of listFiles(join(dataDir, "logs"))) {
      if (f.bytes < 2_000_000) writeText(join(this.dir, `data-logs-${f.name}`), readText(join(dataDir, "logs", f.name)));
    }
  }
}

export function transcript(frames: readonly unknown[]): string {
  return frames.map((f) => JSON.stringify(f)).join("\n") + (frames.length > 0 ? "\n" : "");
}
