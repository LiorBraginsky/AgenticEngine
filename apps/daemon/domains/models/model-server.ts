/**
 * Engine's own local model server: the bundled program (AGENTIC_MODEL_SERVER, set by the app
 * shell) run in router mode over one folder of downloaded models, on a fixed loopback port. It
 * loads a model when a request names it, one at a time. Engine starts it when there is a model,
 * restarts it when the folder changes (the router reads the folder at start) and stops it with
 * the daemon. The child gets a minimal env: no key or token from the daemon's env reaches it.
 *
 * Limit: if the daemon is killed, the server outlives it; the next start finds the port taken
 * and leaves that server running (it serves the same folder).
 */
import { listFiles, pathExists, startProcess, type ChildProcess } from "@agentic/kernel";

/** The server's fixed loopback address. The catalogue's local server named `engine` points here. */
export const MODEL_SERVER_PORT = 47781;
export const MODEL_SERVER_URL = `http://127.0.0.1:${MODEL_SERVER_PORT}/v1`;
export const MODEL_FILE_SUFFIX = ".gguf";

export interface ModelServerOptions {
  /** The bundled program; absent: this build has none and nothing starts. */
  program: string | undefined;
  /** The folder of downloaded models. */
  modelsDir: string;
  /** Tests inject a fake start. */
  start?: (argv: string[], env: Record<string, string>) => Pick<ChildProcess, "kill" | "exited">;
  log?: (line: string) => void;
}

/** The argv for router mode over `dir` on loopback, one model loaded at a time, no web page. */
export function modelServerArgv(program: string, dir: string): string[] {
  return [program, "--models-dir", dir, "--host", "127.0.0.1", "--port", String(MODEL_SERVER_PORT), "--models-max", "1", "--no-webui"];
}

export class ModelServer {
  private child: Pick<ChildProcess, "kill" | "exited"> | null = null;
  private stopped = false;

  constructor(private readonly opts: ModelServerOptions) {}

  /** This build bundles the server. */
  get available(): boolean {
    return this.opts.program !== undefined && pathExists(this.opts.program);
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** The model files in the folder (finished downloads only: a `.part` is not one). */
  models(): { name: string; bytes: number }[] {
    return listFiles(this.opts.modelsDir).filter((f) => f.name.endsWith(MODEL_FILE_SUFFIX));
  }

  /** Start when there is something to serve and nothing runs yet. */
  ensure(): void {
    if (this.stopped || this.child !== null || !this.available || this.models().length === 0) return;
    const program = this.opts.program as string;
    const start = this.opts.start ?? ((argv, env) => startProcess(argv, { env, stdout: "ignore", stderr: "ignore" }));
    try {
      const child = start(modelServerArgv(program, this.opts.modelsDir), { PATH: "/usr/bin:/bin", HOME: this.opts.modelsDir });
      this.child = child;
      this.opts.log?.(`[model-server] started (${this.models().length} model(s))`);
      void child.exited.then((code) => {
        if (this.child === child) this.child = null;
        this.opts.log?.(`[model-server] exited (${code})`);
      });
    } catch {
      this.opts.log?.("[model-server] could not start");
    }
  }

  /** The folder changed: start again so the router sees it. */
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
