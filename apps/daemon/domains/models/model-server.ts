import { background, listFiles, pathExists, startProcess, type ChildProcess } from "@agentic/kernel";

export const MODEL_SERVER_PORT = 47781;
export const MODEL_SERVER_URL = `http://127.0.0.1:${MODEL_SERVER_PORT}/v1`;
export const MODEL_FILE_SUFFIX = ".gguf";

export interface ModelServerOptions {
  program: string | undefined;
  modelsDir: string;
  start?: (argv: string[], env: Record<string, string>) => Pick<ChildProcess, "kill" | "exited">;
  log?: (line: string) => void;
}

export function modelServerArgv(program: string, dir: string): string[] {
  return [program, "--models-dir", dir, "--host", "127.0.0.1", "--port", String(MODEL_SERVER_PORT), "--models-max", "1", "--no-webui"];
}

export class ModelServer {
  private child: Pick<ChildProcess, "kill" | "exited"> | null = null;
  private stopped = false;

  constructor(private readonly opts: ModelServerOptions) {}

  get available(): boolean {
    return this.opts.program !== undefined && pathExists(this.opts.program);
  }

  get running(): boolean {
    return this.child !== null;
  }

  models(): { name: string; bytes: number }[] {
    return listFiles(this.opts.modelsDir).filter((f) => f.name.endsWith(MODEL_FILE_SUFFIX));
  }

  ensure(): void {
    if (this.stopped || this.child !== null || !this.available || this.models().length === 0) return;
    const program = this.opts.program as string;
    const start = this.opts.start ?? ((argv, env) => startProcess(argv, { env, stdout: "ignore", stderr: "ignore" }));
    try {
      const child = start(modelServerArgv(program, this.opts.modelsDir), { PATH: "/usr/bin:/bin", HOME: this.opts.modelsDir });
      this.child = child;
      this.opts.log?.(`[model-server] started (${this.models().length} model(s))`);
      const exit = child.exited.then((code) => {
        if (this.child === child) this.child = null;
        this.opts.log?.(`[model-server] exited (${code})`);
      });
      background(exit, "model-server");
    } catch {
      this.opts.log?.("[model-server] could not start");
    }
  }

  async restart(): Promise<void> {
    const old = this.child;
    this.child = null;
    if (old) {
      old.kill();
      await old.exited;
    }
    this.ensure();
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
    this.child = null;
  }
}
